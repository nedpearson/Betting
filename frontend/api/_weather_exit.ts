// Public reads only. The owner check is performed by the markets route.
import { cityForTicker, climateDay, localDay } from '../src/weatherOdds.js';
import { ladder } from './_weatherLadder.mjs';

const base = 'https://external-api.kalshi.com/trade-api/v2';
type Snapshot = { data: any; at: number };
const pending = new Map<string, Promise<Snapshot>>();
const seriesFees = new Map<string, { at: number; rate: number }>();

// Share simultaneous requests for the same station/day, never reuse a completed book.
function read(path: string) {
  const inflight = pending.get(path);
  if (inflight) return inflight;
  const task = (async () => {
    const response = await fetch(base + path, {
      cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(4300),
    });
    if (!response.ok) throw Error('Kalshi read failed');
    const data = await response.json();
    // The order book has no matching-engine timestamp. Bound HTTP age instead.
    const date = Date.parse(response.headers.get('date') || '');
    const now = Date.now(), age = response.headers.get('age');
    if (!(now - date >= -2000 && now - date < 5000) || (age !== null && age !== '0'))
      throw Error('Stale response');
    return { data, at: Math.min(date, now) };
  })().finally(() => pending.delete(path));
  pending.set(path, task);
  return task;
}

function takerRate(type: unknown, multiplier: unknown) {
  if (type !== 'quadratic' && type !== 'quadratic_with_maker_fees' && type !== 'quadratic_with_combo_maker_fees') return null;
  if (typeof multiplier !== 'number' || !Number.isFinite(multiplier) || multiplier < 0) return null;
  return 0.07 * multiplier;
}

async function seriesRate(ticker: string) {
  const cached = seriesFees.get(ticker);
  if (cached && Date.now() >= cached.at && Date.now() - cached.at < 60_000) return cached.rate;
  const { data, at } = await read('/series/' + ticker);
  const series = data?.series;
  if (series?.ticker !== ticker) throw Error('Wrong series');
  const rate = takerRate(series.fee_type, series.fee_multiplier);
  if (rate !== null) seriesFees.set(ticker, { at, rate });
  return rate;
}

function bids(rows: unknown): [number, number][] {
  if (!Array.isArray(rows)) throw Error('Missing bids');
  const seen = new Set<number>();
  const result = rows.map((row): [number, number] => {
    if (!Array.isArray(row) || row.length !== 2 ||
        typeof row[0] !== 'string' || !/^0\.\d{1,4}$/.test(row[0]) ||
        typeof row[1] !== 'string' || !/^\d+(\.\d{1,2})?$/.test(row[1])) throw Error('Invalid level');
    const price = Number(row[0]), size = Number(row[1]);
    if (price <= 0 || size <= 0 || !Number.isSafeInteger(Math.round(size * 100)) || seen.has(price))
      throw Error('Invalid bids');
    seen.add(price);
    return [price, size];
  });
  return result.sort((a, b) => b[0] - a[0]);
}

function strike(market: any) {
  const { floor_strike: low, cap_strike: high, strike_type: type } = market;
  if (type === 'between' && Number.isInteger(low) && high === low + 1) return 'B' + (low + 0.5);
  if (type === 'less' && low == null && Number.isInteger(high)) return 'T' + high;
  if (type === 'greater' && high == null && Number.isInteger(low)) return 'T' + low;
  return null;
}

// A verified single book can be priced even when its siblings are incomplete.
// Give the portfolio credit for shared settlement only after verifying every
// bracket, including the two tails and any outcomes the owner doesn't hold.
function weatherGroup(plan: ReturnType<typeof localDay>, event: any, now: number) {
  if (event.mutually_exclusive !== true) return;
  try {
    const rows = ladder(plan, event);
    for (const m of event.markets) {
      const { opens, closes } = binaryTerms(m, m.ticker);
      if ((m.series_ticker != null && m.series_ticker !== plan.city.series) ||
          m.status !== 'active' || opens > now || closed(m, closes)) return;
    }
    return { event: plan.event, outcomes: rows.map((row: { ticker: string }) => row.ticker) };
  } catch {
    return;
  }
}

function exitBook(ticker: string, close_time: string, depth: Snapshot, event: any, standard: number | null) {
  const book = depth.data?.orderbook_fp;
  if ([depth.data?.ticker, book?.ticker].some(id => id != null && id !== ticker)) throw Error('Wrong book');
  // Each side is already priced in its own dollars, including NO.
  const yes = bids(book?.yes_dollars), no = bids(book?.no_dollars);
  if (yes.length && no.length && Math.round((yes[0][0] + no[0][0]) * 10_000) >= 10_000)
    throw Error('Locked or crossed book');
  const feeRate = event.fee_type_override == null && event.fee_multiplier_override == null
    ? standard : takerRate(event.fee_type_override, event.fee_multiplier_override);
  return { ticker, fetched_at: new Date(depth.at).toISOString(), close_time, yes, no, feeRate };
}

export async function weatherExit(req: any, res: any) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET') return res.status(405).json({ error: 'GET only' });
  const ticker = req.query?.ticker;
  const city = cityForTicker(ticker);
  const day = city && climateDay(ticker, city);
  const match = city && /^(KXHIGH[A-Z]+-\d\d[A-Z]{3}\d\d)-(B-?\d{1,3}\.5|T-?\d{1,3})$/.exec(ticker);
  const plan = city && day && localDay(city, day.start);
  if (!city || !day || !match || !plan || plan.event !== match[1])
    return res.status(400).json({ error: 'Unsupported daily high contract' });
  const close = day.end - 60_000;
  if (close <= Date.now()) return res.status(409).json({ error: 'Market closed' });
  try {
    const [listing, depth, standard] = await Promise.all([
      read('/events/' + match[1] + '?with_nested_markets=true'),
      read('/markets/' + ticker + '/orderbook?depth=0'),
      seriesRate(city.series).catch(() => null),
    ]);
    const event = listing.data?.event;
    const markets = event?.markets?.filter((m: any) => m?.ticker === ticker);
    const m = markets?.[0], now = Date.now();
    if (event?.event_ticker !== match[1] || event.series_ticker !== city.series || markets?.length !== 1 ||
        m.event_ticker !== match[1] || m.market_type !== 'binary' || strike(m) !== match[2] ||
        Number(m.notional_value_dollars) !== 1 || Date.parse(m.close_time) !== close ||
        m.status !== 'active' || !(Date.parse(m.open_time) <= now && now < close) ||
        m.result || m.settlement_ts || m.expiration_value || now - Math.min(listing.at, depth.at) >= 5000)
      throw Error('Unverified active market');

    const book = exitBook(ticker, m.close_time, depth, event, standard);
    if (uncertainWaiver(m, now)) book.feeRate = null;
    const group = weatherGroup(plan, event, now);
    return res.status(200).json(group ? { ...book, group } : book);
  } catch {
    return res.status(502).json({ error: 'Could not verify an active market and fresh Kalshi bids.' });
  }
}

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Z0-9][A-Z0-9_.-]{0,127}$/.test(value);

function timestamp(value: unknown) {
  if (typeof value !== 'string' ||
      !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value))
    return NaN;
  const day = value.slice(0, 10), parsed = Date.parse(day);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().startsWith(day) ? Date.parse(value) : NaN;
}

// Do not substitute standard fees during a waiver of unknown scope.
function uncertainWaiver(m: any, now: number) {
  return m.fee_waiver_expiration_time != null && !(timestamp(m.fee_waiver_expiration_time) <= now);
}

function binaryTerms(m: any, ticker: string) {
  const opens = timestamp(m?.open_time), closes = timestamp(m?.close_time);
  const dollar = m?.notional_value_dollars;
  if (m?.ticker !== ticker || !identifier(m.event_ticker) || m.market_type !== 'binary' ||
      !(dollar === 1 || (typeof dollar === 'string' && /^1(?:\.0{1,4})?$/.test(dollar))) ||
      !(opens < closes)) throw Error('Invalid contract terms');
  return { opens, closes };
}

function closed(m: any, closes: number) {
  return Date.now() >= closes || ['closed', 'determined', 'settled', 'finalized', 'disputed', 'amended'].includes(m.status)
    || m.result || m.settlement_ts || m.expiration_value;
}

export async function positionExit(req: any, res: any) {
  const ticker = req.query?.ticker;
  if (cityForTicker(ticker)) return weatherExit(req, res);
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET') return res.status(405).json({ error: 'GET only' });
  if (!identifier(ticker)) return res.status(400).json({ error: 'Invalid ticker' });
  try {
    // Resolve the event and series from the exact listing, never from a
    // guessed ticker prefix or a sibling outcome's price.
    const listing = await read('/markets/' + ticker);
    const m = listing.data?.market;
    const { opens, closes } = binaryTerms(m, ticker);
    if (closed(m, closes)) return res.status(409).json({ error: 'Market closed' });
    if (m.status !== 'active' || opens > Date.now()) throw Error('Market not active');

    const parent = await read('/events/' + m.event_ticker + '?with_nested_markets=true');
    const event = parent.data?.event;
    const matches = event?.markets?.filter((row: any) => row?.ticker === ticker);
    if (event?.event_ticker !== m.event_ticker || !identifier(event.series_ticker) || matches?.length !== 1)
      throw Error('Ambiguous event');
    const nested = matches[0];
    const terms = binaryTerms(nested, ticker);
    if (nested.event_ticker !== m.event_ticker || terms.opens !== opens || terms.closes !== closes ||
        [m, nested].some(row => row.series_ticker != null && row.series_ticker !== event.series_ticker))
      throw Error('Conflicting contract terms');
    if (closed(nested, closes)) return res.status(409).json({ error: 'Market closed' });
    if (nested.status !== 'active') throw Error('Market not active');

    const [depth, standard] = await Promise.all([
      read('/markets/' + ticker + '/orderbook?depth=0'), seriesRate(event.series_ticker),
    ]);
    const now = Date.now();
    if (now >= closes) return res.status(409).json({ error: 'Market closed' });
    if (now - Math.min(listing.at, parent.at, depth.at) >= 5000) throw Error('Stale market');
    const book = exitBook(ticker, m.close_time, depth, event, standard);
    if ([m, nested].some(row => uncertainWaiver(row, now))) book.feeRate = null;
    // Holdings may be absent from the catalog. Preserve the verified contract
    // window so a short market stays informational in My Bets.
    return res.status(200).json({ ...book, open_time:m.open_time });
  } catch {
    return res.status(502).json({ error: 'Could not verify an active market and fresh Kalshi bids.' });
  }
}
