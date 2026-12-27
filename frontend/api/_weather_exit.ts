// Public reads only. The owner check is performed by the markets route.
import { cityForTicker, climateDay, localDay } from '../src/weatherOdds.js';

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
  if (series?.ticker !== ticker) return null;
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

export async function weatherExit(req: any, res: any) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET') return res.status(405).json({ error: 'GET only' });
  const ticker = req.query?.ticker;
  const city = cityForTicker(ticker);
  const day = city && climateDay(ticker, city);
  const match = city && /^(KXHIGH[A-Z]+-\d\d[A-Z]{3}\d\d)-(B-?\d{1,3}\.5|T-?\d{1,3})$/.exec(ticker);
  if (!city || !day || !match || localDay(city, day.start).event !== match[1])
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

    const book = depth.data?.orderbook_fp;
    if ([depth.data?.ticker, book?.ticker].some(id => id != null && id !== ticker)) throw Error('Wrong book');
    // Each side is already priced in its own dollars, including NO.
    const yes = bids(book?.yes_dollars), no = bids(book?.no_dollars);
    if (yes.length && no.length && Math.round((yes[0][0] + no[0][0]) * 10_000) >= 10_000)
      throw Error('Locked or crossed book');
    const feeRate = event.fee_type_override == null && event.fee_multiplier_override == null
      ? standard : takerRate(event.fee_type_override, event.fee_multiplier_override);
    return res.status(200).json({
      ticker, fetched_at: new Date(depth.at).toISOString(), close_time: m.close_time, yes, no, feeRate,
    });
  } catch {
    return res.status(502).json({ error: 'Could not verify an active market and fresh Kalshi bids.' });
  }
}
