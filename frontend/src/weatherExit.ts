import { holdingBasis, type SettlementInput } from './holdingMath.ts';

export type ExitBook = {
  ticker: string; fetched_at: string; open_time?: string; close_time: string; feeRate: number | null;
  yes: [number, number][]; no: [number, number][];
  group?: { event: string; outcomes: string[] };
};
export type ExitHolding = SettlementInput & { ticker: string; closeTime?: Date | null; close_time?: string | null };

export type ReviewInput = { ticker: string; side: 'YES' | 'NO'; win: number; netBid: number | null };

type Exit = { reason: string; pnl: null; available?: number; at?: number } |
  { reason: null; pnl: number; average: number; fee: number; proceeds: number; at: number };

const fixed = (n: number, scale: number) => Number.isFinite(n) && n > 0 &&
  Number.isSafeInteger(Math.round(n * scale)) && Math.abs(n * scale - Math.round(n * scale)) < 1e-6;

function valid(levels: ExitBook['yes']) {
  return Array.isArray(levels) && levels.every((row, i) => Array.isArray(row) && row.length === 2 &&
    fixed(row[0], 10000) && row[0] < 1 && fixed(row[1], 100) && (!i || row[0] < levels[i-1][0]));
}

const instant = (value: string) => typeof value === 'string' && /(Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN;

export function priceExit(h: ExitHolding, book: ExitBook | null | undefined,
  now: number, closed = false, resting = false): Exit {
  const pending = (reason: string) => ({ reason, pnl: null });
  if (closed) return pending('Trading closed');
  const basis = holdingBasis(h, now);
  if (basis.loss === null || !fixed(h.contracts, 100)) return pending(h.fees == null ? 'Fees pending' : 'Check account');
  if (resting) return pending('Check open order');
  if (book === undefined) return pending('Checking bids…');
  if (!book || book.ticker !== h.ticker) return pending('Bids unavailable');
  const at = instant(book.fetched_at), closes = instant(book.close_time);
  if (!(at <= now + 5000 && now - at < 25000 && closes > now)) return pending('Check live bids');
  // Verify identity before returning even partial depth or a no-bid comparison.
  if ((h.closeTime != null && (!(h.closeTime instanceof Date) || h.closeTime.getTime() !== closes)) ||
      (h.close_time != null && instant(h.close_time) !== closes)) return pending('Check closing time');
  if (!valid(book.yes) || !valid(book.no) || (book.yes.length && book.no.length &&
      Math.round((book.yes[0][0] + book.no[0][0]) * 10000) >= 10000)) return pending('Check live bids');
  const bids = h.side === 'Yes' ? book.yes : book.no;
  const quantity = Math.round(h.contracts * 100);
  const depth = bids.reduce((s, [, size]) => s + Math.round(size * 100), 0);
  if (depth < quantity) return { ...pending(depth ? 'Partial bids' : 'No bids'), available: depth / 100, at };
  if (!Number.isFinite(book.feeRate) || book.feeRate < 0 || book.feeRate > 1) return pending('Check exit fee');

  // Direct-member sell. Simulate a single taker order, one fill per price level.
  // Integer microdollars, hundredths of contracts and $0.0001 balance precision.
  // https://docs.kalshi.com/getting_started/fee_rounding
  // Exact ceiling at a microdollar. A floating-point rounding error at
  // an integer fee could otherwise lower the cash proceeds by $0.0001.
  const rate = Math.round(book.feeRate * 1e10);
  if (Math.abs(rate / 1e10 - book.feeRate) > 1e-14) return pending('Check exit fee');
  const divisor = BigInt(1e10 * 10000);
  let left = quantity, gross = 0, net = 0, carry = 0;
  for (const [price, size] of bids) {
    const take = Math.min(left, Math.round(size * 100));
    const ticks = Math.round(price * 10000);
    const revenue = take * ticks;
    if (!Number.isSafeInteger(revenue)) return pending('Check bid size');
    const numerator = BigInt(revenue) * BigInt(rate) * BigInt(10000 - ticks);
    const tradeFee = Number((numerator + divisor - BigInt(1)) / divisor);
    const aligned = Math.floor((revenue - tradeFee) / 100) * 100;
    carry += revenue - tradeFee - aligned;
    const rebate = Math.floor(Math.min(carry, revenue - aligned) / 100) * 100;
    carry -= rebate;
    net += aligned + rebate;
    gross += revenue;
    left -= take;
    if (!left) break;
  }
  if (left || !Number.isSafeInteger(gross) || !Number.isSafeInteger(net) || net < 0 || net > gross)
    return pending('Check bid size');
  return { reason: null, pnl: (basis.loss + net / 100) / 10000, proceeds: net / 1e6,
    average: gross / 1e6 / h.contracts, fee: (gross - net) / 1e6, at };
}

// This allowlist is the only data passed to the optional Astra review.
export function compareExit(h: SettlementInput & { ticker: string }, exit: Exit,
  hold: { chance: number; expected: number | null } | null) {
  if (hold?.expected == null || !Number.isFinite(hold.expected) || !h.side ||
      !(hold.chance >= 0 && hold.chance <= 1) || (!('proceeds' in exit) && exit.available === undefined)) return null;
  const input: ReviewInput = { ticker: h.ticker, side: h.side === 'Yes' ? 'YES' : 'NO',
    win: hold.chance,
    // Both inputs are exact at Kalshi's balance precision. Divide once,
    // without rounding away a small advantage across a large position.
    netBid: 'proceeds' in exit ? Math.round(exit.proceeds * 10000) / Math.round(h.contracts * 10000) : null };
  const action: 'HOLD' | 'SELL' = input.netBid !== null && input.netBid > input.win ? 'SELL' : 'HOLD';
  return { input, action, advantage: exit.pnl === null ? null : Math.abs(hold.expected - exit.pnl) };
}
