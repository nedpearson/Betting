import React from 'react';
import { likelyWinner, useWeatherOdds } from '../weatherOddsStore';

const pct = (p: unknown) => (typeof p === 'number' && Number.isFinite(p) ? (p * 100).toFixed(p < 0.1 || p > 0.9 ? 1 : 0) + '%' : '—');
const pts = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? (x >= 0 ? '+' : '−') + Math.abs(x * 100).toFixed(1) + ' pts' : '—');

/** Live model odds strip for a weather market card. Information only. */
export function CardOdds({ ticker }: { ticker: string }) {
  const odds = useWeatherOdds(ticker);
  if (!odds) return null;
  if (odds.loading) return <p className="mt-3 rounded-xl bg-zinc-900 px-3 py-2 text-xs text-zinc-400" role="status">Loading live odds…</p>;
  if (!odds.data) return <p className="mt-3 rounded-xl bg-amber-500/5 px-3 py-2 text-xs text-amber-300">Live odds unavailable right now.</p>;
  const row = odds.data.contracts.find((c: any) => c.ticker === ticker);
  if (!row) return null;
  const winner = likelyWinner(odds.data.contracts) === ticker;
  const gapClass = row.conflict ? 'text-zinc-400' : (row.gap ?? 0) >= 0.03 ? 'text-emerald-300' : (row.gap ?? 0) <= -0.03 ? 'text-rose-300' : 'text-zinc-300';
  return <div aria-label="Live odds" className={`mt-3 rounded-xl border px-3 py-2.5 ${winner ? 'border-emerald-400/60 bg-emerald-400/10' : 'border-zinc-800 bg-zinc-900/60'}`}>
    {winner && <p className="mb-1.5 text-xs font-bold uppercase tracking-wide text-emerald-300">★ Most likely bracket</p>}
    <div className="grid grid-cols-3 gap-2 text-center">
      <div><p className="text-[11px] text-zinc-400">Our chance</p><strong className="text-lg tabular-nums text-white">{pct(row.model_yes)}</strong></div>
      <div><p className="text-[11px] text-zinc-400">Kalshi</p><strong className="text-lg tabular-nums text-zinc-200">{pct(row.market_yes)}</strong></div>
      <div><p className="text-[11px] text-zinc-400">Gap</p><strong className={`text-lg tabular-nums ${gapClass}`}>{row.conflict ? '—' : pts(row.gap)}</strong></div>
    </div>
    <p className="mt-1.5 text-[11px] text-zinc-400">
      {row.conflict ? 'Market nearly settled and disagrees; it likely knows a reading we don’t.'
        : row.pick ? <span className="font-semibold text-emerald-300">Value on {row.pick} · {pts(row.pick === 'YES' ? row.edge?.yes?.edgeAfterFee : row.edge?.no?.edgeAfterFee).replace(' pts', '¢')} after fees</span>
        : 'No clear edge after fees.'}
      {odds.error ? ' · refresh failed, showing last update' : ` · ${odds.data.sources?.minutetemp ? 'minuteTemp + ' : ''}NWS + models · live`}
    </p>
  </div>;
}
