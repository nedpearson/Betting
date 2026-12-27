import type { SettlementInput } from './holdingMath.ts';
import { positionOffset, type PositionOffset } from './positionOffset.ts';
import type { ExitBook } from './weatherExit.ts';

const units = (n: number | null) => {
  if (typeof n !== 'number') return 0;
  const value = Math.round(n * 100);
  return Number.isSafeInteger(value) && value > 0 && value / 100 === n ? value : 0;
};

// For distinct NO brackets in a verified exclusive event, the worst payout
// is total shares minus the largest holding. Selling its excess preserves that
// payout and adds the sale proceeds. Stop at a tie to keep the matched shares.
export function protectedTrim(quantities: number[]): number[] {
  const sizes = quantities.map(units);
  let largest = 0, second = 0;
  for (const size of sizes) {
    if (!size) return quantities.map(() => 0);
    if (size >= largest) {
      second = largest;
      largest = size;
    } else if (size > second) second = size;
  }
  return sizes.map(size => second && size === largest ? (largest - second) / 100 : 0);
}

export function priceReduction(
  h: SettlementInput & { ticker: string; closeTime?: Date | null },
  book: ExitBook | null | undefined, now: number, target: number, closed = false, resting = false,
): PositionOffset {
  // Verify the original account, orders, timing, and book before repricing a
  // smaller slice. Its basis stays with the portfolio, never prorated here.
  const available = positionOffset(h, book, now, closed, resting);
  if (available.type === 'blocked') return available;
  const held = units(h.contracts), requested = units(target);
  if (!requested || requested > held) return { type: 'blocked', reason: 'Check reduction size' };
  const quantity = Math.min(target, available.quantity);
  const sale = quantity === available.quantity ? available : positionOffset({
    ...h, contracts: quantity, payout: quantity, cost: 0, fees: 0, realizedPnl: 0,
  }, book, now, closed, resting);
  if (sale.type === 'blocked') return sale;
  if (!(sale.proceeds > 0)) return { type: 'blocked', reason: 'No proceeds after fees' };
  const remaining = (held - units(sale.quantity)) / 100;
  return { ...sale, remaining, pnl: remaining ? null : sale.pnl };
}
