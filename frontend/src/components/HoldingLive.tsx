import React from 'react';
import type { Market } from '../types';
import { agoLabel, useTick, useWeatherOdds } from '../weatherOddsStore';
import { holdingLive, holdingSnapshot } from '../holdingMath';
import { CardOdds } from './CardOdds';

const money = (n: number | null, signed = false) => n === null ? 'Unavailable' : (signed ? (n >= 0 ? '+' : '−') : '') + '$' + Math.abs(n).toFixed(2);
const cents = (n: number | null, signed = false) => n === null ? 'Unavailable' : (signed ? (n >= 0 ? '+' : '−') : '') + Math.abs(Math.round(n * 1000) / 10) + '¢';
const pct = (n: number | null) => n === null ? 'Unavailable' : (n * 100).toFixed(n < 0.1 || n > 0.9 ? 1 : 0) + '%';
const tone = (n: number | null) => n === null ? 'text-zinc-300' : n > 0.005 ? 'text-emerald-300' : n < -0.005 ? 'text-rose-300' : 'text-zinc-300';

/** Live numbers for a position you hold: live chances, sell-now value, and outcomes. Information only. */
export function HoldingLive({ ticker, side, contracts, cost, payout, market }: {
  ticker: string; side: 'Yes' | 'No' | null; contracts: number | null; cost: number | null; payout: number | null; market?: Market;
}) {
  const odds = useWeatherOdds(ticker, market);
  const now = useTick(5000);
  const snapshot = holdingSnapshot({ ticker, weather: odds !== null, data: odds?.data, error: odds?.error, market, now });
  const live = holdingLive({ side, contracts, cost, payout, ...snapshot });
  const s = side ? side.toUpperCase() : 'your side';
  const stats: [string, string, string?, string?][] = [
    [`Model estimate ${s}`, pct(live.ourChance), live.ourChance === null ? undefined : 'text-white', 'Shown only after model validation'],
    [`Kalshi midpoint ${s}`, cents(live.kalshiChance), undefined, 'Price benchmark; not a win probability'],
    ['Quoted sell price', cents(live.sellPrice), undefined, 'Best bid per contract on your side'],
    ['Value at quoted bid', money(live.worthNow), undefined, 'Before fees; available quantity and fill are unverified'],
    ['Quoted value vs paid', money(live.changeIfSold, true), tone(live.changeIfSold), 'Before fees; not realized profit or loss'],
    [`Profit if ${s} wins`, money(live.profitIfWin, true), 'text-emerald-300', 'Payout minus what you paid, before fees'],
    ['Avg price paid', cents(live.avgPaid), undefined, live.priceMove === null ? undefined : `Now ${cents(live.sellPrice)} (${cents(live.priceMove, true)})`],
    ['Model expected result', money(live.expected, true), tone(live.expected), 'Validated estimate × payout − paid, before fees'],
  ];
  return <div aria-label="Live position data" className="mt-5 rounded-xl border border-zinc-800 bg-zinc-950/40 p-3 sm:p-4">
    <p className={`mb-2 text-xs font-semibold uppercase tracking-wide ${snapshot.state === 'quoted' ? 'text-emerald-300' : 'text-amber-200'}`}>
      {snapshot.state === 'quoted' ? 'Quote checked ' + agoLabel(snapshot.quoteAt ?? 0, now)
        : snapshot.state === 'pending_settlement' ? 'Awaiting Kalshi settlement'
        : snapshot.state === 'closed' ? 'Trading closed' : 'Live values unavailable'}
    </p>
    {(snapshot.reason || snapshot.modelReason) && <p role="status" className="mb-3 text-xs leading-relaxed text-zinc-400">{snapshot.reason || snapshot.modelReason}</p>}
    <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
      {stats.map(([label, value, cls, note]) => <div key={label} className="min-w-0">
        <dt className="text-[11px] leading-tight text-zinc-500">{label}</dt>
        <dd className={`mt-0.5 text-base font-semibold tabular-nums ${cls || 'text-zinc-100'}`}>{value}</dd>
        {note && <p className="text-[10px] leading-tight text-zinc-600">{note}</p>}
      </div>)}
    </dl>
    {snapshot.modelAvailable && <CardOdds ticker={ticker} snapshot={market} />}
  </div>;
}
