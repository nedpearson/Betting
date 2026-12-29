// A display-only check on the live board. It does not change the forecasts,
// the paper study's locked decisions, or any order parameters.
import { qualify } from './qualification.ts';
import type { Market, Opportunity } from './types.js';
import { quoteNumber } from './quoteMath.ts';

type WeatherRow = ReturnType<typeof import('./weatherOdds.js').priceWeatherContract> & {
  status: string; close_time: string | null; without_minutetemp_yes?: number;
};
type WeatherSnapshot = {
  validation?: { status?: string; reason?: string };
  terms_verified?: boolean;
  terms_hold?: string;
  minute_hold?: string;
  minute_board?: { high_f: number; markets: Market[] };
  retrieved: string;
  quotes_fetched_at: string;
  event: string;
  city: { key: string; station?: string };
  climate_day: { start: string; end: string };
  model: {
    over: boolean;
    readings?: string;
    minute_adjusted_models?: number;
    public_high_conflict?: boolean;
    minute_high_conflict?: { source: string; rounded: number; report: number };
    forecast?: { models: number; mu: number; sigma: number } | null;
    running_high?: { lo: number; hi: number } | null;
    current?: { time: string; f: number; source?: string } | null;
  };
  contracts: WeatherRow[];
};

const timestamp = (s: unknown) => typeof s === 'string' && /(Z|[+-]\d\d:\d\d)$/.test(s) ? Date.parse(s) : NaN;
function recent(s: unknown, now: number, ttl = 90_000) {
  const age = now - timestamp(s);
  return age >= -5000 && age < ttl;
}

function open(status: string, close: unknown, now: number) {
  return (status === 'active' || status === 'open') && timestamp(close) > now;
}

function validBook(bid: number | null, ask: number | null, noAsk: number | null) {
  return unit(bid) && unit(ask) && unit(noAsk) && bid > 0 && bid < ask && ask < 1
    && Math.abs(bid + noAsk - 1) < 1e-8;
}

export function freshMarket(market: Market, now = Date.now()) {
  return market.is_stale === false && recent(market.fetched_at, now) && open(market.status, market.close_time, now)
    && (market.no_bid == null || Math.abs((quoteNumber(market.no_bid) ?? -2) + (quoteNumber(market.yes_ask) ?? -2) - 1) < 1e-8)
    && validBook(quoteNumber(market.yes_bid), quoteNumber(market.yes_ask), quoteNumber(market.no_ask));
}

const unit = (x: unknown): x is number => typeof x === 'number' && x >= 0 && x <= 1;

// Conservative allowances for one contract: whole-cent fee rounding and
// half-cent slippage. These are buffers, not an exact Kalshi fee quotation.
export function pickValue(chance: number | null, ask: number | null) {
  if (!unit(chance) || !unit(ask) || ask === 0 || ask === 1) return null;
  const fee = Math.ceil(7 * ask * (1 - ask)) / 100;
  const cost = Number((ask + fee + 0.005).toFixed(6));
  const net = Number((chance - cost).toFixed(8));
  return { chance, cost, net, likelyWinner: chance > 0.5 && net > 0 };
}

// The detail feed is fetched separately. Withhold cues while prices disagree
// or when the selected contract can no longer be confirmed.
export function checkedDetail(market: Market, detail?: { contract: Market; retrieved: string } | null, now = Date.now()): Market {
  const selected = detail?.contract;
  if (selected?.ticker === market.ticker && freshMarket(market, now)
      && freshMarket({ ...selected, is_stale: false, fetched_at: detail?.retrieved }, now)
      && timestamp(market.close_time) === timestamp(selected.close_time)
      && quoteNumber(market.yes_ask) === quoteNumber(selected.yes_ask)
      && quoteNumber(market.no_ask) === quoteNumber(selected.no_ask)) return market;
  return { ...market, is_stale: true };
}

// The opportunity's probabilities already refer to the selected side, including NO.
export function modelValue(market: Market, model: Opportunity, now = Date.now()) {
  if (model.validation?.status !== 'validated' || !freshMarket(market, now) || market.ticker !== model.ticker || !['BUY_YES', 'BUY_NO'].includes(model.action)) return null;
  const ask = quoteNumber(model.action === 'BUY_YES' ? market.yes_ask : market.no_ask);
  const value = qualify(model, now);
  if (!value || value.ask !== ask || value.close !== timestamp(market.close_time)) return null;
  // A short window needs a fresh two-sided match, including the opposite side.
  const open = timestamp(market.open_time);
  if (/^[A-Z0-9]+15M-/.test(market.ticker) || value.close - open === 900000) {
    const fetched = timestamp(market.fetched_at), book = timestamp(value.checked);
    if (!(value.close - open === 900000 && open <= fetched && open <= book &&
        fetched <= now && now - fetched < 5000 && now - book < 5000 && value.close - now > 30000 &&
        value.yesBid === quoteNumber(market.yes_bid) && value.noBid === quoteNumber(market.no_bid) &&
        1 - value.yesBid - value.noBid <= 0.03000001)) return null;
  }
  return value;
}

function weatherWarning(data: WeatherSnapshot, error: string | null, now: number): string | null {
  if (error) return 'Refresh failed. Waiting for a new quote.';
  if (!recent(data.retrieved, now) || !recent(data.quotes_fetched_at, now)) return 'Waiting for fresh weather and price data.';
  // A fallback forecast cannot clear the server's hold on a private station.
  if (typeof data.minute_hold === 'string' && data.minute_hold.trim()) return data.minute_hold;
  const start = timestamp(data.climate_day?.start), end = timestamp(data.climate_day?.end);
  if (!(start < end)) return 'The climate day is unverified.';
  if (data.model.over || now >= end) return 'The climate day has ended.';
  const fc = data.model.forecast;
  if (!fc || !Number.isInteger(fc.models) || fc.models < 1 || !Number.isFinite(fc.mu) || !Number.isFinite(fc.sigma) || !(fc.sigma > 0)) return 'Forecast data is incomplete.';
  if (now >= start) {
    const { current, running_high: high } = data.model;
    // Match the primary station freshness windows in highDistribution.
    const ttl = (data.city?.key === 'nyc' ? 90 : 20) * 60000;
    if (!high || !Number.isFinite(high.lo) || !Number.isFinite(high.hi) || !(high.hi >= high.lo) || !current || !Number.isFinite(current.f) ||
        timestamp(current.time) < start || !recent(current.time, now, ttl)) {
      return 'Waiting for a recent station reading and today’s high.';
    }
  }
  return null;
}

function contractWarning(data: WeatherSnapshot, row: WeatherRow, now: number, market?: Market): string | null {
  if (!data.event || !row.ticker.startsWith(data.event + '-') || !open(row.status, row.close_time, now))
    return 'The contract is closed or its status is unverified.';
  if (!validBook(row.yes_bid, row.yes_ask, row.no_ask) ||
      (row.no_bid != null && (!unit(row.no_bid) || Math.abs(row.no_bid + row.yes_ask! - 1) > 1e-8))) return 'Waiting for a consistent two-sided quote.';
  if (!unit(row.model_yes) || !unit(row.market_yes) || !Number.isFinite(row.gap) ||
      Math.abs(row.market_yes - (row.yes_bid! + row.yes_ask!) / 2) > 1e-8 ||
      Math.abs(row.gap! - (row.model_yes - row.market_yes)) > 1e-8)
    return 'The model estimate or quote midpoint is incomplete or inconsistent.';
  if (market?.ticker === row.ticker) {
    if (!freshMarket(market, now)) return 'The market list needs a fresh, open quote.';
    if (timestamp(market.close_time) !== timestamp(row.close_time) || quoteNumber(market.yes_ask) !== row.yes_ask ||
        quoteNumber(market.no_ask) !== row.no_ask) return 'Prices or close times changed. Waiting for the feeds to agree.';
  }
  return null;
}

function edgeWarning(row: WeatherRow): string | null {
  if (row.pick && !row.conflict) {
    const value = weatherValue(row);
    const edge = row.pick === 'YES' ? row.edge?.yes : row.edge?.no;
    if (!value || !edge || !Number.isFinite(edge.edgeAfterFee))
      return 'The edge is unverified or too small after costs.';
  }
  return null;
}

export function weatherValue(row?: WeatherRow | null) {
  if (!row || row.conflict || !unit(row.model_yes) || !unit(row.market_yes)) return null;
  const value = row.pick === 'YES' ? pickValue(row.model_yes, row.yes_ask)
    : row.pick === 'NO' ? pickValue(1 - row.model_yes, row.no_ask) : null;
  return value && value.net >= 0.03 ? value : null;
}

/** Missing validation metadata must never promote an older response into a pick. */
export function weatherValidationReason(data?: { validation?: { status?: string; reason?: string } } | null): string | null {
  if (data?.validation?.status === 'validated') return null;
  const reason = data?.validation?.reason;
  return (typeof reason === 'string' && reason.trim()) || 'Live weather probabilities have not been validated against enough out-of-sample settlements.';
}

// Brackets share one daily-high distribution. If a credible quote contradicts
// that distribution, withhold the whole event's picks rather than moving the
// highlight to a neighbouring bracket. Only apply this to a complete partition.
function checkPartition(data: WeatherSnapshot, now: number): 'incomplete' | 'clear' | 'conflict' {
  if (data.contracts.length < 2 || new Set(data.contracts.map(c => c.ticker)).size !== data.contracts.length) return 'incomplete';
  const intervals: { lo: number; hi: number }[] = [];
  let total = 0;
  for (const row of data.contracts) {
    if (!row.ticker.startsWith(data.event + '-') || !open(row.status, row.close_time, now) || !unit(row.model_yes)) return 'incomplete';
    total += row.model_yes;
    const low = row.floor_strike, high = row.cap_strike;
    switch (row.strike_type) {
      case 'less':
      case 'less_or_equal':
        if (!Number.isInteger(high)) return 'incomplete';
        intervals.push({ lo: -Infinity, hi: high! + (row.strike_type === 'less' ? -0.5 : 0.5) });
        break;
      case 'greater':
      case 'greater_or_equal':
        if (!Number.isInteger(low)) return 'incomplete';
        intervals.push({ lo: low! + (row.strike_type === 'greater' ? 0.5 : -0.5), hi: Infinity });
        break;
      case 'between':
        if (!Number.isInteger(low) || !Number.isInteger(high) || low! > high!) return 'incomplete';
        intervals.push({ lo: low! - 0.5, hi: high! + 0.5 });
        break;
      default: return 'incomplete';
    }
  }
  intervals.sort((a, b) => a.lo - b.lo);
  if (intervals[0].lo !== -Infinity || intervals.at(-1)!.hi !== Infinity || Math.abs(total - 1) > 1e-5 ||
      intervals.some((r, i) => i > 0 && r.lo !== intervals[i - 1].hi)) return 'incomplete';
  return data.contracts.some(row => row.conflict && validBook(row.yes_bid, row.yes_ask, row.no_ask)) ? 'conflict' : 'clear';
}

// Keep valid research estimates visible, but do not present stale/closed books
// as a usable probability, midpoint or purchase price.
// Never mutate the shared snapshot or turn a skip into a new pick.
export function screenWeather<T extends WeatherSnapshot>(data: T, error: string | null, market?: Market, now = Date.now()) {
  const common = weatherWarning(data, error, now);
  const validation = weatherValidationReason(data);
  const partition = checkPartition(data, now);
  const high = data.model.minute_high_conflict;
  const conflict = partition === 'conflict' ? 'The model and market disagree on this day’s high. All brackets are held for review.'
    : data.model.public_high_conflict ? 'An NWS observation exceeds the MinuteTemp high range. All brackets are held for review.'
    : high ? 'The MinuteTemp high and station report disagree. All brackets are held for review.' : null;
  // A missing bid changes liquidation value, not the station's distribution.
  // Preserve it separately for settlement only. Never repopulate a screened
  // quote, gap or entry recommendation from this value.
  const validDay = !common && !high && !data.model.public_high_conflict && data.terms_verified === true &&
    data.model.over === false && data.contracts.length === 6;
  const canProject = validDay && partition === 'clear';
  // A price disagreement can be stress-tested in a paid what-if review.
  // Never use the scenario as a pick, live forecast or portfolio valuation.
  const scenario = validDay && partition === 'conflict' && timestamp(data.climate_day.start) > now &&
    data.contracts.some(c => c.conflict && !contractWarning(data, c, now) && Math.abs(c.gap!) >= .25 - 1e-10);
  const contracts = data.contracts.map(row => {
    const matches = !market || (
      market.ticker === row.ticker && (!market.event_ticker || market.event_ticker === data.event) &&
      open(market.status, market.close_time, now) && timestamp(market.close_time) === timestamp(row.close_time)
    );
    const heldModelYes = canProject && !row.conflict && matches ? row.model_yes : null;
    const scenarioYes = scenario && matches && !contractWarning(data, row, now) ? row.model_yes : null;
    const unavailable = common || contractWarning(data, row, now, market);
    if (unavailable) return { ...row, heldModelYes, scenarioYes, pick: null, holdReason: unavailable, researchUsable: false,
      model_yes: null, market_yes: null, gap: null, yes_ask: null, no_ask: null, yes_bid: null, no_bid: null, edge: null };
    const warning = row.conflict
      ? 'The forecast and Kalshi midpoint differ by ' + Math.abs(row.gap! * 100).toFixed(1) + ' percentage points.' +
        (partition === 'conflict' ? ' All brackets are held for review.' : '')
      : conflict;
    const holdReason = warning || validation || edgeWarning(row);
    return holdReason ? { ...row, heldModelYes, scenarioYes, pick: null, holdReason, researchUsable: true } : { ...row, heldModelYes, scenarioYes, researchUsable: true };
  });
  return { ...data, contracts, partition };
}
