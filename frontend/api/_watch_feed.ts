import { cityForTicker, climateDay, localDay } from '../src/weatherOdds.js';
import { getKalshiCredentials, kalshiRequest, type KalshiCredentials } from './_kalshi.js';
import { accountNumber, mapOrder, mapPosition } from './_portfolio_mapping.js';
import { calculateSignal, type WatchSignal } from './_watch_calc.js';
import { weatherExit } from './_weather_exit.js';
import { weatherOdds } from './_weather_odds.js';

// A failed page must never look like a closed position or a canceled order.
async function pages(creds: KalshiCredentials, field: 'market_positions' | 'orders') {
  const path = field === 'orders' ? '/portfolio/orders?status=resting&limit=100'
    : '/portfolio/positions?count_filter=position&limit=100';
  const rows: Record<string, any>[] = [];
  const seen = new Set<string>();
  let cursor = '';
  do {
    const url = path + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
    const { ok, data } = await kalshiRequest('GET', url, undefined, creds);
    if (!ok || !Array.isArray(data?.[field]) || data.error ||
        !data[field].every((r: any) => r && typeof r === 'object' && !Array.isArray(r))) {
      throw Error('Incomplete Kalshi account response');
    }
    rows.push(...data[field]);
    cursor = data.cursor ?? '';
    if (typeof cursor !== 'string' || seen.has(cursor)) throw Error('Invalid Kalshi pagination');
    seen.add(cursor);
  } while (cursor);
  return rows;
}

// Invoke the existing vetted readers in process. No client keys, cookies,
// authorization header, query options or request body are forwarded.
async function collect(ticker: string, token: unknown, forecast: boolean) {
  const headers = typeof token === 'string' ? { 'x-vercel-oidc-token': token } : {};
  const req = { method: 'GET', headers, query: { ticker } };
  let result: any;
  const res = {
    setHeader() {},
    status(code: number) {
      return { json(body: any) { if (code === 200) result = body; } };
    },
  };
  try {
    if (forecast) await weatherOdds(req, res, true);
    else await weatherExit(req, res);
    return result;
  } catch {
    return undefined;
  }
}

async function forecastFor(event: string, token: unknown) {
  // A slow station must not suppress a verified New York liquidity alert.
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), 9000); });
  try { return await Promise.race([collect(event, token, true), deadline]); }
  finally { clearTimeout(timer!); }
}

export async function liveSignals(req: any): Promise<{
  holdings: { ticker: string; side: string }[]; signals: WatchSignal[];
}> {
  const creds = getKalshiCredentials();
  if (!creds) throw Error('Kalshi account unavailable');
  const verifiedAt = new Date().toISOString();
  const [positions, orders] = await Promise.all([pages(creds, 'market_positions'), pages(creds, 'orders')]);
  const resting = new Set(orders.map(row => {
    const { ticker } = mapOrder(row);
    if (!ticker || ticker.trim() !== ticker) throw Error('Unknown resting order');
    return ticker;
  }));
  const seen = new Set<string>();
  const active = [];
  for (const row of positions) {
    const position = mapPosition(row);
    const { ticker } = position;
    const n = accountNumber(row.position_fp ?? row.position);
    if (!ticker || ticker.trim() !== ticker || seen.has(ticker) || n === null ||
        Math.abs(n) !== accountNumber(position.contracts)) throw Error('Ambiguous Kalshi position');
    seen.add(ticker);
    if (!n) continue;
    const city = cityForTicker(ticker);
    const day = city && climateDay(ticker, city);
    const match = /^(KXHIGH[A-Z]+-\d{2}[A-Z]{3}\d{2})-(?:B-?\d{1,3}\.5|T-?\d{1,3})$/.exec(ticker);
    if (!city || !day || !match || localDay(city, day.start).event !== match[1] ||
        day.end - 60000 <= Date.now()) continue;
    active.push({ position, event: match[1] });
  }

  const token = req?.headers?.['x-vercel-oidc-token'];
  const forecasts = new Map<string, Promise<any>>();
  const holdings = active.map(({ position: p }) => ({ ticker: p.ticker, side: p.side.toUpperCase() }));
  const results = await Promise.all(active.map(async ({ position, event }) => {
    if (resting.has(position.ticker)) return null;
    if (!forecasts.has(event)) forecasts.set(event, forecastFor(event, token));
    const [weather, book] = await Promise.all([forecasts.get(event), collect(position.ticker, token, false)]);
    return calculateSignal(position, verifiedAt, weather, book, Date.now());
  }));
  return { holdings, signals: results.filter((s): s is WatchSignal => s !== null) };
}
