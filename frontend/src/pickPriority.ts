import type { Market } from './types';

// Identify the original contract window, never just the time left on the clock.
export function isQuarterMarket(market: Pick<Market, 'ticker' | 'open_time' | 'close_time'>) {
  return /^[A-Z0-9_]+15M(?:-|$)/i.test(market.ticker) ||
    Date.parse(market.close_time || '') - Date.parse(market.open_time || '') === 900_000;
}

// Only screened opportunities can move ahead of the default order.
export function prioritizePicks<T extends {value:{net:number; conservativeNet?:number} | null}>(ordered:T[]) {
  const edge = (row:T) => {
    const n = row.value?.conservativeNet;
    return n !== undefined && Number.isFinite(n) && n > 0 ? n : 0;
  };
  return [...ordered].sort((a,b)=>edge(b)-edge(a));
}
