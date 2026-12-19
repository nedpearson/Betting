import React, { useState } from 'react';
import { ArrowUpRight, Copy } from 'lucide-react';
import { quotePercent, quoteNumber, scenarioAmount } from '../quoteMath';
import { kalshiSeriesUrl } from '../marketPresentation';
type Quote = { ticker: string; event_ticker?: string | null; yes_sub_title?: string | null; yes_bid?: string; yes_ask?: string; no_bid?: string; no_ask?: string; status?: string; close_time?: string };
const usd = (n: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(n);
export function QuotePercentages({ market }: { market: Quote }) {
  const p = quotePercent(market);
  return <div aria-label="Market-implied percentages" className="mt-2 flex flex-wrap gap-2 text-xs text-zinc-400"><span>YES midpoint <strong className="text-zinc-200">{p ? p.yes.toFixed(1) + '%' : 'Unavailable'}</strong></span><span>· NO midpoint <strong className="text-zinc-200">{p ? p.no.toFixed(1) + '%' : 'Unavailable'}</strong></span><span>· Exchange midpoint, not AI forecast</span></div>;
}
// Plain-language reason a side can't be previewed, or null when it can.
export function unavailableReason(ask: number | null): string | null {
  if (ask === null) return 'Nobody is selling this side right now, so there is no price to preview.';
  if (ask <= 0 || ask > 1) return 'No valid price for this side right now.';
  return null;
}
// Selectable, but worth a warning: at 100¢ the side pays back only what it costs.
export function sideWarning(ask: number | null): string | null {
  return ask !== null && ask >= 1 ? 'At 100¢ this side costs $1.00 to win $1.00, so it gains nothing even if right. That usually means the market is nearly decided.' : null;
}
export function ContractReview({ market }: { market: Quote }) {
  // A different contract always starts a fresh review, including in research views.
  return <ContractReviewContent key={market.ticker} market={market} />;
}
function ContractReviewContent({ market }: { market: Quote }) {
  const [side, setSide] = useState<'yes' | 'no' | null>(null);
  const [quantity, setQuantity] = useState('');
  const [copied, setCopied] = useState(false);
  const ask = side === 'yes' ? market.yes_ask : side === 'no' ? market.no_ask : null;
  const values = scenarioAmount(ask, /^\d+$/.test(quantity) ? Number(quantity) : null);
  const destination = kalshiSeriesUrl(market.ticker, { eventTicker: market.event_ticker, side });
  const closed = !['open', 'active'].includes(market.status || '') || !market.close_time || !Number.isFinite(Date.parse(market.close_time)) || Date.parse(market.close_time) <= Date.now();
  return <section aria-label="Contract review" className="space-y-4 rounded-2xl border border-zinc-800 bg-zinc-950/30 p-4">
    <div><h3 className="font-semibold text-white">Preview your bet</h3><p className="mt-1 text-sm text-zinc-400">Nothing is picked or recommended for you. Tap YES or NO yourself, then enter a quantity to see the possible payout.</p></div>
    <div className="grid grid-cols-2 gap-2">{(['yes', 'no'] as const).map(s => {
      const a = quoteNumber(s === 'yes' ? market.yes_ask : market.no_ask);
      const why = unavailableReason(a);
      const warn = sideWarning(a);
      const picked = side === s;
      return <div key={s} className="flex flex-col gap-1">
        <button type="button" aria-pressed={picked} disabled={why !== null} aria-describedby={why || warn ? `why-${s}-${market.ticker}` : undefined} onClick={() => setSide(picked ? null : s)} className={`min-h-14 rounded-xl border px-3 py-2 text-sm disabled:cursor-not-allowed disabled:opacity-40 ${picked ? 'border-emerald-400 bg-emerald-400/10 text-emerald-200' : 'border-zinc-700 bg-zinc-900 text-zinc-300'}`}>{picked ? 'Your pick: ' : 'Review '}{s.toUpperCase()}<strong className="ml-2 tabular-nums">{a === null ? 'No quote' : `${Number((a * 100).toFixed(2))}¢`}</strong></button>
        {(why || warn) && <p id={`why-${s}-${market.ticker}`} className="px-1 text-xs leading-snug text-amber-300/90">{why || warn}</p>}
      </div>;
    })}</div>
    <label className="block text-sm text-zinc-300">Example contract quantity<input type="number" min="1" max="10000" step="1" inputMode="numeric" value={quantity} onChange={e => setQuantity(e.target.value)} className="mt-1.5 min-h-11 w-full rounded-xl border border-zinc-700 bg-zinc-950 px-3" placeholder="How many contracts?" /></label>
    {values && <div className="grid grid-cols-2 gap-2 text-sm" aria-label="Illustrative payout calculation">{[['Cost before fees', values.cost], ['Maximum loss before fees', values.maxLoss], ['Gross payout if correct', values.payout], ['Gain if correct before fees', values.gainIfWin]].map(([k, v]) => <div key={String(k)} className="rounded-xl bg-zinc-900 p-3"><p className="text-xs text-zinc-400">{k}</p><strong className="mt-1 block text-lg font-semibold tabular-nums text-white">{usd(Number(v))}</strong></div>)}</div>}
    <p className="text-xs leading-relaxed text-zinc-400">Illustrative arithmetic only. Quote time and available fill are unverified; actual price and fees are confirmed on Kalshi. No order is created here.{closed ? ' Market opening status or closing time is not verified.' : ''}</p>
    <div className="flex flex-wrap items-center gap-2">{destination && <a href={destination} target="_blank" rel="noopener noreferrer" className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-emerald-400 px-4 text-sm font-semibold text-zinc-950 hover:bg-emerald-300">Continue on Kalshi<ArrowUpRight className="h-4 w-4" /></a>}<button type="button" className="flex min-h-11 items-center gap-2 rounded-xl border border-zinc-700 px-3 text-xs text-zinc-300" onClick={async () => { try { await navigator.clipboard.writeText(market.ticker); setCopied(true); } catch { setCopied(false); } }}><Copy className="h-3.5 w-3.5" />{copied ? 'Ticker copied' : 'Copy contract ticker'}</button></div>
    <p className="break-all text-xs text-zinc-500">{destination ? `Opens this exact contract${side ? ` with ${side.toUpperCase()} selected` : ''} on Kalshi.` : 'The exact Kalshi destination could not be verified.'}{market.yes_sub_title ? ` Confirm “${market.yes_sub_title}”${side ? ` · ${side.toUpperCase()}` : ''} before placing a bet.` : ''} Contract: {market.ticker}</p>
  </section>;
}
