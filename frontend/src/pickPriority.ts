import type { Market } from './types';

// Identify the original contract window, never just the time left on the clock.
export function isQuarterMarket(market: Market) {
  return /^[A-Z0-9_]+15M(?:-|$)/i.test(market.ticker) ||
    Date.parse(market.close_time || '') - Date.parse(market.open_time || '') === 900_000;
}

// The board and cards use the same ranked tickers. Keep ties stable and do not
// transform a research lean into a validated opportunity or change its value.
export function prioritizePicks<T extends {m:Market; value:{net:number; conservativeNet?:number} | null}>(
  ordered:T[], leaders:ReadonlyArray<{ticker:string}>,
) {
  const ranks = new Map(leaders.map((row,i)=>[row.ticker,i]));
  const rank = (row:T) => ranks.get(row.m.ticker) ?? ranks.size;
  const edge = (row:T) => {
    const n = row.value?.conservativeNet;
    return n !== undefined && Number.isFinite(n) && n > 0 ? n : 0;
  };
  return [...ordered].sort((a,b)=>rank(a)-rank(b) || edge(b)-edge(a));
}
