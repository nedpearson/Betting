// Pure arithmetic for a held position. Information only: never an order or advice.
export type HoldingLiveInput = {
  side: 'Yes' | 'No' | null; contracts: number | null; cost: number | null; payout: number | null;
  yesBid: number | null; yesAsk: number | null; noBid: number | null; noAsk: number | null;
  modelYes: number | null; marketYes: number | null;
};

const ok = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n);
const probability = (n: number | null | undefined): n is number => ok(n) && n >= 0 && n <= 1;
const tradablePrice = (n: number | null | undefined): n is number => probability(n) && n > 0 && n < 1;

type Quote = {
  ticker?: string; status?: unknown; close_time?: unknown; fetched_at?: unknown; is_stale?: unknown;
  yes_bid?: unknown; yes_ask?: unknown; no_bid?: unknown; no_ask?: unknown;
  model_yes?: unknown; holdReason?: unknown; researchUsable?: boolean;
};
type WeatherData = {
  event?: string; retrieved?: unknown; quotes_fetched_at?: unknown;
  climate_day?: { start?: unknown; end?: unknown }; model?: { over?: unknown };
  validation?: { status?: unknown }; contracts?: Quote[];
};
const number = (value: unknown): number | null => {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim()))) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};
const timestamp = (value: unknown) => typeof value === 'string' && /(Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN;
const status = (value: unknown) => typeof value === 'string' ? value.toLowerCase() : '';
const recent = (value: unknown, now: number) => {
  const age = now - timestamp(value);
  return age >= -5000 && age < 90_000;
};

export function holdingClosed(state: unknown, close: unknown, now = Date.now()) {
  return ['closed', 'determined', 'settled', 'finalized'].includes(status(state)) || timestamp(close) <= now;
}

function openBook(quote: Quote | undefined, now: number) {
  if (!quote || !['active', 'open'].includes(status(quote.status)) || !(timestamp(quote.close_time) > now)) return null;
  const yesBid = number(quote.yes_bid), yesAsk = number(quote.yes_ask);
  if (!tradablePrice(yesBid) || !tradablePrice(yesAsk) || yesBid >= yesAsk) return null;
  // The opposite bid is implied by a real ask, not by a missing/zero offer.
  const noBid = quote.no_bid == null ? 1 - yesAsk : number(quote.no_bid);
  const noAsk = quote.no_ask == null ? 1 - yesBid : number(quote.no_ask);
  if (!tradablePrice(noBid) || !tradablePrice(noAsk) || noBid >= noAsk ||
      Math.abs(yesBid + noAsk - 1) > 1e-8 || Math.abs(yesAsk + noBid - 1) > 1e-8) return null;
  return { yesBid, yesAsk, noBid, noAsk };
}

/** Check source state before any held-position quote or model arithmetic. */
export function holdingSnapshot({ ticker, weather, data, market, error, now = Date.now() }: {
  ticker: string; weather: boolean; data?: WeatherData | null; market?: Quote; error?: string | null; now?: number;
}) {
  const row = data?.contracts?.find(c => c.ticker === ticker);
  const matching = !market || market.ticker === ticker;
  const final = [row, market].some(q => ['settled', 'finalized'].includes(status(q?.status)));
  const closed = [row, market].some(q => q && holdingClosed(q.status, q.close_time, now));
  const ended = weather && (data?.model?.over === true || timestamp(data?.climate_day?.end) <= now);
  const empty = { yesBid: null, yesAsk: null, noBid: null, noAsk: null, modelYes: null, marketYes: null,
    modelAvailable: false, quoteAt: null, modelReason: null };
  if (closed || ended) return { ...empty, state: final ? 'closed' : 'pending_settlement',
    reason: final ? 'Trading is closed. Check Kalshi for the official settlement.'
      : ended ? 'The climate day has ended. Awaiting Kalshi settlement; live estimates are unavailable.'
      : 'Trading has closed. Awaiting Kalshi settlement; live values are unavailable.' };
  if (!matching || (data?.event && !ticker.startsWith(data.event + '-'))) return { ...empty, state: 'unavailable', reason: 'The quote does not match this holding.' };
  if (error) return { ...empty, state: 'unavailable', reason: 'Refresh failed. Waiting for fresh price data.' };
  // A screened-out book cannot be restored by a different dashboard snapshot.
  if (row?.researchUsable === false) return { ...empty, state: 'unavailable',
    reason: typeof row.holdReason === 'string' ? row.holdReason : 'Waiting for matching quotes.' };

  const rowBook = recent(data?.retrieved, now) && recent(data?.quotes_fetched_at, now) ? openBook(row, now) : null;
  const marketBook = market?.is_stale === false && recent(market.fetched_at, now) ? openBook(market, now) : null;
  if (rowBook && marketBook && (['yesBid', 'yesAsk', 'noBid', 'noAsk'] as const).some(k => Math.abs(rowBook[k] - marketBook[k]) > 1e-8))
    return { ...empty, state: 'unavailable', reason: 'The price feeds disagree. Waiting for matching quotes.' };
  const book = rowBook ?? marketBook;
  if (!book) return { ...empty, state: 'unavailable', reason: 'Fresh, open two-sided quotes are unavailable.' };
  const start = timestamp(data?.climate_day?.start), end = timestamp(data?.climate_day?.end);
  const modelYes = number(row?.model_yes);
  const modelAvailable = !!rowBook && data?.validation?.status === 'validated' && !row?.holdReason &&
    data?.model?.over === false && start < end && now < end && probability(modelYes);
  return { ...book, state: 'quoted', reason: null,
    modelYes: modelAvailable ? modelYes : null, modelAvailable,
    // A checked midpoint is a quote benchmark, not a forecast probability.
    marketYes: (book.yesBid + book.yesAsk) / 2,
    quoteAt: timestamp(rowBook ? data?.quotes_fetched_at : market?.fetched_at),
    modelReason: modelAvailable ? null : typeof row?.holdReason === 'string' ? row.holdReason
      : 'Forecast probability has not passed validation. Expected result is unavailable.' };
}

export function holdingLive(h: HoldingLiveInput) {
  const yes = h.side === 'Yes';
  const mine = (p: number | null) => (probability(p) && h.side ? (yes ? p : 1 - p) : null);
  // What one contract of your side would sell for right now (best bid). NO bid falls back to 1 − YES ask.
  const sellPrice = !h.side ? null : yes ? (tradablePrice(h.yesBid) ? h.yesBid : null)
    : h.noBid !== null ? (tradablePrice(h.noBid) ? h.noBid : null) : tradablePrice(h.yesAsk) ? 1 - h.yesAsk : null;
  const buyPrice = !h.side ? null : yes ? (tradablePrice(h.yesAsk) ? h.yesAsk : null) : tradablePrice(h.noAsk) ? h.noAsk : null;
  const avgPaid = ok(h.cost) && ok(h.contracts) && h.contracts > 0 ? h.cost / h.contracts : null;
  const worthNow = ok(sellPrice) && ok(h.contracts) ? sellPrice * h.contracts : null;
  const changeIfSold = ok(worthNow) && ok(h.cost) ? worthNow - h.cost : null;
  const profitIfWin = ok(h.payout) && ok(h.cost) ? h.payout - h.cost : null;
  const ourChance = mine(h.modelYes);
  const kalshiChance = mine(h.marketYes);
  const expected = ok(ourChance) && ok(h.payout) && ok(h.cost) ? ourChance * h.payout - h.cost : null;
  const priceMove = ok(sellPrice) && ok(avgPaid) ? sellPrice - avgPaid : null;
  return { sellPrice, buyPrice, avgPaid, worthNow, changeIfSold, profitIfWin, ourChance, kalshiChance, expected, priceMove };
}

export type SettlementInput = Pick<HoldingLiveInput, 'side' | 'contracts' | 'cost' | 'payout'> & {
  fees: number | null; realizedPnl: number | null; costExcludesFees: boolean; verifiedAt?: string;
};

// Both account adapters report remaining exposure before fees. Realized P&L
// and fees cover the whole ticker, including partial closes. Account for both
// once. A held position does not pay a second entry fee or cross another spread.
export function holdingBasis(h: SettlementInput, now = Date.now()) {
  const missing = (reason: string) => ({ reason, loss: null, payout: null });
  if (h.side !== 'Yes' && h.side !== 'No') return missing('Check position side.');
  if (!recent(h.verifiedAt, now)) return missing('Refresh My Bets for a recent account balance and position.');
  if (!ok(h.fees) || h.fees < 0) return missing('Fees unavailable. Waiting for Kalshi to report this market’s fees.');
  if (!ok(h.realizedPnl)) return missing('Waiting for Kalshi to report realized P&L for this market.');
  if (h.costExcludesFees !== true || !ok(h.cost) || !ok(h.contracts) || h.contracts <= 0 ||
      h.payout !== h.contracts || h.cost < 0 || h.cost > h.contracts)
    return missing('Waiting for a verified cost basis, contract count and payout.');
  // Kalshi account amounts use four decimal places. Keep them until display.
  const amounts = [h.cost, h.realizedPnl, h.fees, h.payout].map(n => Math.round(n * 10000));
  if (!amounts.every(Number.isSafeInteger)) return missing('Position amounts could not be verified.');
  const [cost, realized, fees, payout] = amounts;
  return { reason: null, loss: realized - cost - fees, payout };
}

export function heldSettlement(h: SettlementInput, modelYes: number | null, now = Date.now()) {
  if (!probability(modelYes) || (h.side !== 'Yes' && h.side !== 'No')) return null;
  const chance = h.side === 'Yes' ? modelYes : 1 - modelYes;
  const { loss, payout, reason } = holdingBasis(h, now);
  if (loss === null) return { chance, reason, expected: null, win: null, loss: null };
  return {
    chance, reason: null, win: (loss + payout) / 10000, loss: loss / 10000,
    expected: (loss + chance * payout) / 10000,
  };
}
