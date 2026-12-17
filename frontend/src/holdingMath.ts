// Pure arithmetic for a held position. Information only: never an order or advice.
export type HoldingLiveInput = {
  side: 'Yes' | 'No' | null; contracts: number | null; cost: number | null; payout: number | null;
  yesBid: number | null; yesAsk: number | null; noBid: number | null; noAsk: number | null;
  modelYes: number | null; marketYes: number | null;
};

const ok = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n);

export function holdingLive(h: HoldingLiveInput) {
  const yes = h.side === 'Yes';
  const mine = (p: number | null) => (ok(p) && h.side ? (yes ? p : 1 - p) : null);
  // What one contract of your side would sell for right now (best bid). NO bid falls back to 1 − YES ask.
  const sellPrice = !h.side ? null : yes ? (ok(h.yesBid) ? h.yesBid : null) : ok(h.noBid) ? h.noBid : ok(h.yesAsk) ? 1 - h.yesAsk : null;
  const buyPrice = !h.side ? null : yes ? (ok(h.yesAsk) ? h.yesAsk : null) : ok(h.noAsk) ? h.noAsk : null;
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
