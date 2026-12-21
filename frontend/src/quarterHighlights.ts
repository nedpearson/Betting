import type { featuredSnapshot } from '../api/_terminal';
import { quoteNumber } from './quoteMath.ts';
import { fresh } from './components/liveSession.ts';

export const featured = ['KXBTC15M', 'KXETH15M', 'KXSOL15M', 'KXXRP15M'] as const;
export type QuarterSnapshot = {
  series: string;
  market: Awaited<ReturnType<typeof featuredSnapshot>>['market'];
  fetched_at: string;
  error?: string;
};
export type QuarterFeed = { fetched_at: string; snapshots: QuarterSnapshot[] };
export const maxBookAge = 5000;
const stamp = (s: unknown) => typeof s === 'string' && /T.*(Z|[+-]\d\d:\d\d)$/.test(s) ? Date.parse(s) : NaN;
const depth = (x: unknown) => typeof x === 'string' && /^\d+(\.\d+)?$/.test(x) && Number.isFinite(Number(x)) ? Number(x) : 0;

// A recent receipt bounds time since the request. The exchange does not
// timestamp these book levels. Neither a midpoint nor depth establishes value.
export function readQuarter(snapshot: QuarterSnapshot, now: number) {
  const { market: m, series, fetched_at } = snapshot;
  if (!m || m.quote_source !== 'orderbook_fp' || m.strike_type !== 'greater_or_equal' || snapshot.error || !fresh(fetched_at, now, maxBookAge) || m.status !== 'active'
    || typeof m.event_ticker !== 'string' || !m.event_ticker.startsWith(series + '-')
    || typeof m.ticker !== 'string' || !m.ticker.startsWith(m.event_ticker + '-')
    || typeof m.rules_primary !== 'string' || !m.rules_primary.trim() || !Number.isFinite(m.floor_strike)) return null;
  const start = stamp(m.open_time), end = stamp(m.close_time);
  if (!(start <= now && now < end && end - start === 900000 && stamp(fetched_at) >= start)) return null;
  const bid = quoteNumber(m.yes_bid), ask = quoteNumber(m.yes_ask);
  const noBid = quoteNumber(m.no_bid), noAsk = quoteNumber(m.no_ask);
  const size = Math.min(depth(m.yes_bid_size), depth(m.yes_ask_size));
  if (bid === null || ask === null || noBid === null || noAsk === null
    || !(bid > 0 && bid < ask && ask < 1 && size >= 1)
    || Math.abs(bid + noAsk - 1) > 1e-8 || Math.abs(ask + noBid - 1) > 1e-8) return null;
  const spread = Math.round((ask - bid) * 10000) / 100;
  const seconds = Math.ceil((end - now) / 1000);
  const midpoint = (bid + ask) / 2;
  // If the spread includes 50 cents, neither side has a clear majority bid.
  const favorite = bid > 0.5 ? 'YES' : noBid > 0.5 ? 'NO' : null;
  return { market: m, series, fetched_at, size, seconds, spread, midpoint, favorite };
}

export type QuickMarket = NonNullable<ReturnType<typeof readQuarter>>;

export function quarterBoard(page: QuarterFeed | undefined, now: number) {
  const snapshots = Array.isArray(page?.snapshots) && fresh(page.fetched_at, now, maxBookAge) ? page.snapshots : [];
  // Keep positions fixed even when the highlighted book changes under a pointer.
  const rows = featured.map(series => {
    const matches = snapshots.filter(s => s?.series === series);
    return matches.length === 1 ? readQuarter(matches[0], now) : null;
  });
  const highlight = rows.filter((r): r is QuickMarket => !!r && r.spread <= 3 && r.seconds > 30)
    .sort((a, b) => a.spread - b.spread || b.size - a.size)[0];
  return { rows, highlight };
}
