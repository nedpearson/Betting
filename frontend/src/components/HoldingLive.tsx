import React from 'react';
import type { Market } from '../types';
import { useWeatherOdds } from '../weatherOddsStore';
import { holdingLive } from '../holdingMath';
import { CardOdds } from './CardOdds';

const num = (x: unknown) => { const n = typeof x === 'number' ? x : typeof x === 'string' && x.trim() ? Number(x) : NaN; return Number.isFinite(n) ? n : null; };
const money = (n: number | null, signed = false) => n === null ? '—' : (signed ? (n >= 0 ? '+' : '−') : '') + '$' + Math.abs(n).toFixed(2);
const cents = (n: number | null, signed = false) => n === null ? '—' : (signed ? (n >= 0 ? '+' : '−') : '') + Math.abs(Math.round(n * 1000) / 10) + '¢';
const pct = (n: number | null) => n === null ? '—' : (n * 100).toFixed(n < 0.1 || n > 0.9 ? 1 : 0) + '%';
const tone = (n: number | null) => n === null ? 'text-zinc-300' : n > 0.005 ? 'text-emerald-300' : n < -0.005 ? 'text-rose-300' : 'text-zinc-300';

/** Live numbers for a position you hold: live chances, sell-now value, and outcomes. Information only. */
export function HoldingLive({ ticker, side, contracts, cost, payout, market }: {
  ticker: string; side: 'Yes' | 'No' | null; contracts: number | null; cost: number | null; payout: number | null; market?: Market;
}) {
  const odds = useWeatherOdds(ticker);
  const row = odds?.data?.contracts?.find((c: any) => c.ticker === ticker);
  const yesBid = num(row?.yes_bid) ?? num(market?.yes_bid), yesAsk = num(row?.yes_ask) ?? num(market?.yes_ask);
  const noBid = num(row?.no_bid) ?? num(market?.no_bid), noAsk = num(row?.no_ask) ?? num(market?.no_ask);
  const mid = yesBid !== null && yesAsk !== null && yesAsk >= yesBid ? (yesBid + yesAsk) / 2 : yesAsk;
  const live = holdingLive({ side, contracts, cost, payout, yesBid, yesAsk, noBid, noAsk, modelYes: num(row?.model_yes), marketYes: num(row?.market_yes) ?? mid });
  const s = side ? side.toUpperCase() : 'your side';
  const stats: [string, string, string?, string?][] = [
    [`Our chance ${s} wins`, pct(live.ourChance), live.ourChance === null ? undefined : 'text-white', 'Live forecast model for this market'],
    [`Kalshi's chance ${s} wins`, pct(live.kalshiChance), undefined, 'Market midpoint price'],
    ['Sell price now', cents(live.sellPrice), undefined, 'Best bid per contract on your side'],
    ['Worth if sold now', money(live.worthNow), undefined, 'Before fees; not a guaranteed fill'],
    ['If sold now vs paid', money(live.changeIfSold, true), tone(live.changeIfSold), 'Before fees'],
    [`Profit if ${s} wins`, money(live.profitIfWin, true), 'text-emerald-300', 'Payout minus what you paid, before fees'],
    ['Avg price paid', cents(live.avgPaid), undefined, live.priceMove === null ? undefined : `Now ${cents(live.sellPrice)} (${cents(live.priceMove, true)})`],
    ['Model expected result', money(live.expected, true), tone(live.expected), 'Our chance × payout − paid. An estimate, not advice'],
  ];
  return <div aria-label="Live position data" className="mt-5 rounded-xl border border-zinc-800 bg-zinc-950/40 p-3 sm:p-4">
    <p className="mb-3 text-xs font-semibold uppercase tracking-wide text-emerald-300">Live now</p>
    <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
      {stats.map(([label, value, cls, note]) => <div key={label} className="min-w-0">
        <dt className="text-[11px] leading-tight text-zinc-500">{label}</dt>
        <dd className={`mt-0.5 text-base font-semibold tabular-nums ${cls || 'text-zinc-100'}`}>{value}</dd>
        {note && <p className="text-[10px] leading-tight text-zinc-600">{note}</p>}
      </div>)}
    </dl>
    <CardOdds ticker={ticker} />
  </div>;
}
