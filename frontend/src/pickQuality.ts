// A display-only check on the live board. It does not change the forecasts,
// the paper study's locked decisions, or any order parameters.
import type { Market, Opportunity } from './types';
import { quoteNumber } from './quoteMath.ts';

type WeatherRow = ReturnType<typeof import('./weatherOdds').priceWeatherContract> & {
  status: string; close_time: string | null;
};
type WeatherSnapshot = {
  retrieved: string;
  quotes_fetched_at: string;
  event: string;
  city: { key: string };
  climate_day: { start: string; end: string };
  model: {
    over: boolean;
    forecast?: { models: number; mu: number; sigma: number } | null;
    running_high?: { lo: number; hi: number } | null;
    current?: { time: string; f: number } | null;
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
    && validBook(quoteNumber(market.yes_bid), quoteNumber(market.yes_ask), quoteNumber(market.no_ask));
}

const unit = (x: unknown): x is number => typeof x === 'number' && x >= 0 && x <= 1;

// Allow for a whole-cent rounded taker fee and half-cent slippage on one
// contract. Fee schedules and actual execution prices can differ at Kalshi.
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
  if (!freshMarket(market, now) || market.ticker !== model.ticker || !['BUY_YES', 'BUY_NO'].includes(model.action)) return null;
  const ask = quoteNumber(model.action === 'BUY_YES' ? market.yes_ask : market.no_ask);
  const chance = quoteNumber(model.estimated_probability);
  const conservative = quoteNumber(model.conservative_probability);
  const cap = quoteNumber(model.max_entry_price);
  const edge = quoteNumber(model.conservative_edge);
  if (ask === null || cap === null || ask > cap || quoteNumber(model.entry_price) !== ask ||
      chance === null || conservative === null || conservative > chance || !edge) return null;
  const value = pickValue(chance, ask);
  return value && conservative > value.cost ? value : null;
}

function weatherWarning(data: WeatherSnapshot, error: string | null, now: number): string | null {
  if (error) return 'Refresh failed. Waiting for a new quote.';
  if (!recent(data.retrieved, now) || !recent(data.quotes_fetched_at, now)) return 'Waiting for fresh weather and price data.';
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
  if (!validBook(row.yes_bid, row.yes_ask, row.no_ask)) return 'Waiting for a consistent two-sided quote.';
  if (market?.ticker === row.ticker) {
    if (!freshMarket(market, now)) return 'The market list needs a fresh, open quote.';
    if (timestamp(market.close_time) !== timestamp(row.close_time) || quoteNumber(market.yes_ask) !== row.yes_ask ||
        quoteNumber(market.no_ask) !== row.no_ask) return 'Prices or close times changed. Waiting for the feeds to agree.';
  }
  if (row.pick && !row.conflict) {
    const value = weatherValue(row);
    const edge = row.pick === 'YES' ? row.edge?.yes : row.edge?.no;
    if (!value || value.net <= 0 || !edge || !Number.isFinite(edge.edgeAfterFee) || edge.edgeAfterFee < 0.03)
      return 'The edge is unverified or too small after costs.';
  }
  return null;
}

export function weatherValue(row?: WeatherRow | null) {
  if (!row || row.conflict || !unit(row.model_yes) || !unit(row.market_yes)) return null;
  if (row.pick === 'YES') return pickValue(row.model_yes, row.yes_ask);
  if (row.pick === 'NO') return pickValue(1 - row.model_yes, row.no_ask);
  return null;
}

// Keep stale data available for context, but withdraw the pick in every view.
// Never mutate the shared snapshot or turn a skip into a new pick.
export function screenWeather<T extends WeatherSnapshot>(data: T, error: string | null, market?: Market, now = Date.now()) {
  const common = weatherWarning(data, error, now);
  const contracts = data.contracts.map(row => {
    const holdReason = common || contractWarning(data, row, now, market);
    return holdReason ? { ...row, pick: null, holdReason } : row;
  });
  return { ...data, contracts };
}
