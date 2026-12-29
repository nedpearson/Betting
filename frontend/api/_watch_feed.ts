import { cityForTicker, climateDay, localDay } from '../src/weatherOdds.js';
import { holdingDisplay } from '../src/components/portfolioDisplay.js';
import { positionPlan, type PlanInput } from '../src/positionPlan.js';
import { holdingBasis } from '../src/holdingMath.js';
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

export type PaperGroup = {
  event: string; at: number; closes: number;
  rows: { ticker:string; side:string; contracts:number; basis:number;
    sold:number; fees:number; proceeds:number; limit:number | null }[];
};

export async function liveSignals(req: any): Promise<{
  holdings: { ticker: string; side: string }[]; signals: WatchSignal[];
  paper: PaperGroup[];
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
  // A pending order on any bracket could change the event's coverage.
  const eventOf = (ticker: string) => ticker.split('-', 2).join('-');
  const blocked = new Set([...resting].map(eventOf));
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
        day.end - 60000 <= Date.now()) {
      blocked.add(eventOf(ticker));
      continue;
    }
    active.push({ position, event: match[1] });
  }

  const token = req?.headers?.['x-vercel-oidc-token'];
  const forecasts = new Map<string, Promise<any>>();
  const holdings = active.map(({ position: p }) => ({ ticker: p.ticker, side: p.side.toUpperCase() }));
  const reads = await Promise.all(active.map(async ({ position, event }) => {
    if (blocked.has(event)) return null;
    if (!forecasts.has(event)) forecasts.set(event, forecastFor(event, token));
    const [weather, book] = await Promise.all([forecasts.get(event), collect(position.ticker, token, false)]);
    return { weather, book };
  }));

  // Recheck freshness at a common instant after the slowest read. A missing or
  // unpriced sibling cannot make a paired holding look like a standalone sale.
  const now = Date.now(), signals: WatchSignal[] = [];
  const groups = new Map<string, { signal: WatchSignal; input: PlanInput }[]>();
  for (const [i, { position, event }] of active.entries()) {
    const read = reads[i];
    if (!read) continue; // Resting, already blocked above.
    const signal = calculateSignal(position, verifiedAt, read.weather, read.book, now);
    if (signal) signals.push(signal);
    if (!signal?.action || signal.at > now || signal.win == null || signal.hold == null ||
        signal.netBid == null || signal.quantity !== signal.contracts) {
      blocked.add(event);
      continue;
    }
    const siblings = groups.get(event) ?? [];
    siblings.push({ signal, input: {
      position: { ...holdingDisplay(position), verifiedAt }, closed: false, resting: false,
      book: read.book, settlement: { chance: signal.win, expected: signal.hold },
    } });
    groups.set(event, siblings);
  }
  const paper: PaperGroup[] = [];
  for (const [event, siblings] of groups) {
    if (blocked.has(event)) continue;
    const plan = positionPlan(siblings.map(row => row.input), now, 'protect');
    if (!plan || plan.boundsOnly || plan.steps.some(s => s.action !== 'HOLD' && !s.sale)) continue;
    for (const [i, step] of plan.steps.entries()) {
      const { signal } = siblings[i];
      signal.plan = !step.sale ? 'HOLD' : step.sale.remaining > 0 ? 'PARTIAL' : 'FULL';
      if (step.sale?.remaining > 0) {
        signal.trim = { quantity:step.sale.quantity, limit:step.sale.sellLimit, avg:step.sale.avgSell,
          exitFee:step.sale.fee };
      }
    }
    // Keep the copied basis and exact fee-rounded fills out of watch notices
    // and model inputs. Never treat a WAIT as a valid part of a paper plan.
    if (plan.steps.some(s => s.action !== 'HOLD' && s.action !== 'SELL')) continue;
    const rows = siblings.flatMap(({signal,input},i) => {
      const {loss} = holdingBasis(input.position, now);
      const sale = plan.steps[i].sale;
      if (loss === null || (sale && (sale.side !== signal.side || sale.at !== signal.at))) return [];
      return [{ticker:signal.ticker, side:signal.side, contracts:signal.contracts, basis:loss/10000,
        sold:sale?.quantity ?? 0, fees:sale?.fee ?? 0, proceeds:sale?.proceeds ?? 0, limit:sale?.sellLimit ?? null}];
    });
    if (rows.length === siblings.length) paper.push({event, rows,
      at: Math.min(...siblings.map(s => s.signal.at)), closes:siblings[0].signal.closes});
  }
  return { holdings, signals, paper };
}
