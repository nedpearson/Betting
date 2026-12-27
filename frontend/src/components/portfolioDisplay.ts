import type { Market } from '../types.js';

export function portfolioNumber(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim())) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function portfolioMoney(value: unknown): string {
  const n = portfolioNumber(value);
  return n === null ? 'Unavailable' : new Intl.NumberFormat('en-US', {
    style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 4,
  }).format(n);
}

// Settings exposes the original balance payload. Prefer its precise dollar fields
// over the legacy wrapper, which can round fractional cents or supply a zero.
export function exchangeBalanceDollars(balance: unknown, field: 'balance' | 'portfolio_value'): number | null {
  if (!balance || typeof balance !== 'object') return null;
  const raw = balance as Record<string, unknown>;
  const dollars = raw[`${field}_dollars`];
  const n = dollars !== undefined && dollars !== null ? portfolioNumber(dollars) : portfolioNumber(raw[field]);
  if (n === null || n < 0) return null;
  return dollars !== undefined && dollars !== null ? n : n / 100;
}

export function portfolioCount(value: unknown): string {
  const n = portfolioNumber(value);
  return n === null ? 'Unavailable' : new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(Math.abs(n));
}

export function portfolioDate(value: unknown): Date | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const numeric = portfolioNumber(value);
  const date = numeric === null ? new Date(String(value)) : new Date(numeric < 1e11 ? numeric * 1000 : numeric);
  return Number.isFinite(date.getTime()) ? date : null;
}

export function portfolioTimestamp(value: unknown): string {
  const date = portfolioDate(value);
  return date ? date.toLocaleString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  }) : 'Unavailable';
}

export interface HoldingInput {
  ticker: string;
  side?: string | null;
  contracts?: string | number | null;
  cost_basis?: string | null;
  cost_basis_excludes_fees?: boolean;
  exposure_dollars?: string | null;
  current_value?: string | null;
  unrealized_pnl?: string | null;
  realized_pnl?: string | null;
  realized_pnl_dollars?: string | null;
  fees_paid?: string | null;
  fees_paid_dollars?: string | null;
  max_payout?: string | null;
  last_updated?: string | number | null;
  last_updated_ts?: string | number | null;
  title?: string | null;
  close_time?: string | null;
}

export function holdingDisplay(position: HoldingInput, markets: Market[] = []) {
  const market = markets.find(item => item.ticker === position.ticker);
  const count = portfolioNumber(position.contracts);
  const rawSide = position.side?.toLowerCase();
  const holdingSide: 'Yes' | 'No' | null = count !== null && count < 0 ? 'No' : rawSide === 'yes' ? 'Yes' : rawSide === 'no' ? 'No' : null;
  const contracts = count === null ? null : Math.abs(count);
  const currentValue = portfolioNumber(position.current_value);
  const sourcePayout = portfolioNumber(position.max_payout);
  return {
    ticker: position.ticker,
    title: market?.title?.trim() || position.title?.trim() || position.ticker || 'Market name unavailable',
    subtitle: market?.yes_sub_title?.trim() || null,
    side: holdingSide,
    contracts,
    cost: portfolioNumber(position.cost_basis ?? position.exposure_dollars),
    costExcludesFees: position.cost_basis_excludes_fees === true,
    currentValue,
    // Do not repeat legacy placeholder P&L without a verified position valuation.
    unrealizedPnl: currentValue === null ? null : portfolioNumber(position.unrealized_pnl),
    realizedPnl: portfolioNumber(position.realized_pnl ?? position.realized_pnl_dollars),
    fees: portfolioNumber(position.fees_paid ?? position.fees_paid_dollars),
    payout: sourcePayout !== null && sourcePayout >= 0 ? sourcePayout : holdingSide && contracts !== null ? contracts : null,
    closeTime: portfolioDate(market?.close_time ?? position.close_time),
    sourceTime: position.last_updated ?? position.last_updated_ts,
    status: market?.status?.toLowerCase() || null,
  };
}

export function transactionLabel(row: { side?: string | null; action?: string | null; outcome_side?: string | null }): string {
  const action = row.action === 'buy' ? 'Bought' : row.action === 'sell' ? 'Sold' : null;
  const leg = row.side === 'yes' ? 'Yes' : row.side === 'no' ? 'No' : null;
  if (action && leg) return `${action} ${leg}`;
  const direction = row.outcome_side === 'yes' ? 'Yes' : row.outcome_side === 'no' ? 'No' : null;
  return direction ? `Trade toward ${direction}` : 'Trade details unavailable';
}

// Match the sign and the highlight to the displayed cent, including rounded zero.
export function resultCents(n: number) {
  return Math.sign(n) * Math.round((Math.abs(n) + 1e-10) * 100);
}

export function settlementResult(n: number) {
  const value = resultCents(n);
  return (value === 0 ? '' : value > 0 ? '+' : '−') + '$' + (Math.abs(value) / 100).toFixed(2);
}
