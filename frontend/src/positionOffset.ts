import { priceExit, type ExitBook, type ExitHolding } from './weatherExit.ts';

export type PositionOffset = { type: 'blocked'; reason: string } | {
  type: 'offer'; quantity: number; remaining: number;
  side: 'YES' | 'NO'; opposite: 'YES' | 'NO';
  sellLimit: number; buyLimit: number; avgSell: number; avgBuy: number;
  /** Direct sale only. No offset fee or offset P&L is inferred. */
  fee: number; proceeds: number; pnl: number | null; at: number;
};

// A sale and a purchase of the opposite side use the same depth. Quote
// alternatives for that quantity once, never two independently fillable orders.
export function positionOffset(h: ExitHolding, book: ExitBook | null | undefined,
  now: number, closed = false, resting = false): PositionOffset {
  const full = priceExit(h, book, now, closed, resting);
  if (!('proceeds' in full) && !full.available) return { type: 'blocked', reason: full.reason };
  if (!book || !h.ticker?.trim() || h.contracts == null)
    return { type: 'blocked', reason: 'Check live bids' };

  const quantity = 'proceeds' in full ? h.contracts : full.available!;
  // priceExit already verified the original holding. For a partial book,
  // reprice only the available slice, without assigning it a cost basis.
  const sale = 'proceeds' in full ? full : priceExit({
    ...h, contracts: quantity, payout: quantity, cost: 0, realizedPnl: 0, fees: 0,
  }, book, now);
  if (!('proceeds' in sale)) return { type: 'blocked', reason: sale.reason };

  const yes = h.side === 'Yes';
  const units = Math.round(quantity * 100);
  let left = units;
  for (const [bid, size] of yes ? book.yes : book.no) {
    left -= Math.round(size * 100);
    if (left > 0) continue;
    // Stop at the last level consumed, including exact fractional boundaries.
    const ticks = Math.round(bid * 10000);
    return {
      type: 'offer', quantity, remaining: (Math.round(h.contracts * 100) - units) / 100,
      side: yes ? 'YES' : 'NO', opposite: yes ? 'NO' : 'YES',
      sellLimit: ticks / 10000, buyLimit: (10000 - ticks) / 10000,
      avgSell: sale.average, avgBuy: 1 - sale.average,
      fee: sale.fee, proceeds: sale.proceeds, pnl: full.pnl, at: sale.at,
    };
  }
  return { type: 'blocked', reason: 'Check bid size' };
}
