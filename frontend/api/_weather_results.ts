// Read only the owner's unarchived settled positions. The endpoint returns
// aggregate counts and totals, never trading records or account identifiers.
import { getKalshiCredentials, signKalshiHeaders } from './_kalshi.js';

const path = '/trade-api/v2/portfolio/positions';
const base = 'https://external-api-read.kalshi.com' + path + '?settlement_status=settled&count_filter=total_traded&limit=100';
const months = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ');
const invalid = (): never => { throw Error('Incomplete settled positions'); };

// https://docs.kalshi.com/api-reference/portfolio/get-positions.md
// P&L is before fees. Responses support six decimals. Sum in microdollars.
function money(value: unknown): bigint {
  if (typeof value !== 'string' || !/^-?\d{1,12}(?:\.\d{1,6})?$/.test(value)) return invalid();
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole + fraction.padEnd(6, '0'));
}

function amounts(row: any) {
  const pnl = money(row.realized_pnl_dollars), fees = money(row.fees_paid_dollars);
  if (fees < 0n) return invalid();
  return { pnl, fees };
}

function eventDate(event: string) {
  const m = /^KXHIGH[A-Z0-9]+-(\d{2})([A-Z]{3})(\d{2})$/.exec(event);
  if (!m) return invalid();
  const month = months.indexOf(m[2]), date = new Date(Date.UTC(2000 + Number(m[1]), month, Number(m[3])));
  if (month < 0 || date.getUTCMonth() !== month || date.getTime() > Date.now()) return invalid();
  return date.toISOString().slice(0,10);
}

function asInt(value: bigint) {
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : invalid();
}

export async function settledWeather(read: (url:string) => Promise<any>) {
  const cursors = new Set<string>(), seen = new Set<string>();
  let positions = 0, positive = 0, negative = 0, flat = 0, pnl = 0n, fees = 0n;
  let gains = 0n, losses = 0n, best = 0n, worst = 0n, feeFlips = 0;
  let first: string | null = null, last: string | null = null;
  let cursor = '';
  // Page limits count events. A single event can include many brackets.
  // Compare each event total with the sum of its markets, never count both.
  for (let page = 0; page < 50; page++) {
    const data = await read(base + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
    if (data?.error || !Array.isArray(data?.event_positions) || !Array.isArray(data?.market_positions) ||
        data.event_positions.length > 100) return invalid();
    const groups = new Map<string, {date:string; pnl:bigint; fees:bigint; count:number}>();
    for (const row of data.event_positions) {
      const event = row?.event_ticker;
      if (typeof event !== 'string' || !event || event.trim() !== event || seen.has(event)) return invalid();
      seen.add(event);
      if (event.startsWith('KXHIGH')) groups.set(event, {date:eventDate(event), ...amounts(row), count:0});
    }
    const markets = new Set<string>();
    for (const row of data.market_positions) {
      const ticker = row?.ticker;
      if (typeof ticker !== 'string' || !ticker || ticker.trim() !== ticker) return invalid();
      if (!ticker.startsWith('KXHIGH')) continue;
      const match = /^(KXHIGH[A-Z0-9]+-\d{2}[A-Z]{3}\d{2})-[BT]-?\d{1,3}(?:\.\d+)?$/.exec(ticker);
      const group = match && groups.get(match[1]);
      if (!group || markets.has(ticker)) return invalid();
      markets.add(ticker);
      const value = amounts(row);
      group.pnl -= value.pnl;
      group.fees -= value.fees;
      group.count++;
      pnl += value.pnl;
      fees += value.fees;
      positions++;
    }
    for (const row of data.event_positions) {
      const group = groups.get(row.event_ticker);
      if (!group) continue;
      if (!group.count || group.pnl !== 0n || group.fees !== 0n) return invalid();
      const value = amounts(row);
      // Count one payout per verified city-day, including all its brackets.
      const net = value.pnl - value.fees;
      if (net > 0n) {
        positive++;
        gains += net;
        if (net > best) best = net;
      } else if (net < 0n) {
        negative++;
        losses -= net;
        if (-net > worst) worst = -net;
      } else flat++;
      if (value.pnl > 0n && net <= 0n) feeFlips++;
      if (!first || group.date < first) first = group.date;
      if (!last || group.date > last) last = group.date;
    }
    // Kalshi's schema permits an omitted final cursor. Never accept a
    // malformed cursor, loop, upstream error or local budget as completion.
    cursor = data.cursor === undefined ? '' : data.cursor;
    if (typeof cursor !== 'string' || cursor.trim() !== cursor || cursors.has(cursor)) return invalid();
    if (!cursor) {
      if (gains - losses !== pnl - fees) return invalid();
      return { positions, positive, negative, flat, first, last,
        realizedMicros:asInt(pnl), feesMicros:asInt(fees), netMicros:asInt(pnl-fees), checkedAt:new Date().toISOString(),
        payoffs:{gains:asInt(gains),losses:asInt(losses),best:asInt(best),worst:asInt(worst),feeFlips} };
    }
    if (!data.event_positions.length) return invalid();
    cursors.add(cursor);
  }
  return invalid();
}

export async function weatherResults(req: any, res: any) {
  if (req.method !== 'GET') return res.status(405).json({ok:false});
  const detailed = req.query?.results === 'weather-payoffs';
  if ((!detailed && req.query?.results !== 'weather') || Object.keys(req.query).length !== 1)
    return res.status(400).json({ok:false});
  try {
    // Ignore browser-provided credential overrides. Never follow a signed
    // redirect or cache the exchange response.
    const credentials = getKalshiCredentials();
    if (!credentials) return invalid();
    const signal = AbortSignal.timeout(12000);
    const report = await settledWeather(async url => {
      const headers = signKalshiHeaders('GET', path, credentials.keyId, credentials.privateKeyPem);
      const response = await fetch(url, {method:'GET', headers, signal, cache:'no-store', redirect:'error', credentials:'omit'});
      if (response.status !== 200) return invalid();
      return response.json();
    });
    // Installed clients prior to this release expect precisely ten fields.
    const {payoffs, ...summary} = report;
    return res.status(200).json(detailed ? report : summary);
  } catch {
    return res.status(503).json({ok:false});
  }
}
