import React from 'react';
import { agoLabel, likelyWinner, useTick, useWeatherOdds } from '../weatherOddsStore';
import { liveTemps, readingsLabel, reasonsFor } from '../oddsReasoning';

const pct = (p: unknown) => (typeof p === 'number' && Number.isFinite(p) ? (p * 100).toFixed(p < 0.1 || p > 0.9 ? 1 : 0) + '%' : '—');
const pts = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? (x >= 0 ? '+' : '−') + Math.abs(x * 100).toFixed(1) + ' pts' : '—');
const cents = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? (x >= 0 ? '+' : '−') + Math.abs(Math.round(x * 100)) + '¢' : '—');

/** Live model odds for a weather market. Information only. `compact` fits a table cell. */
export function CardOdds({ ticker, compact = false }: { ticker: string; compact?: boolean }) {
  const odds = useWeatherOdds(ticker);
  const now = useTick(5000);
  if (!odds) return compact ? <span className="text-zinc-600">—</span> : null;
  if (odds.loading) return compact ? <span className="text-zinc-500">…</span> : <p className="mt-3 rounded-xl bg-zinc-900 px-3 py-2 text-xs text-zinc-400" role="status">Loading live odds…</p>;
  if (!odds.data) return compact ? <span className="text-amber-300">unavailable</span> : <p className="mt-3 rounded-xl bg-amber-500/5 px-3 py-2 text-xs text-amber-300">Live odds unavailable right now.</p>;
  const row = odds.data.contracts.find((c: any) => c.ticker === ticker);
  if (!row) return compact ? <span className="text-zinc-600">—</span> : null;
  const winner = likelyWinner(odds.data.contracts) === ticker;
  const gapClass = row.conflict ? 'text-zinc-400' : (row.gap ?? 0) >= 0.03 ? 'text-emerald-300' : (row.gap ?? 0) <= -0.03 ? 'text-rose-300' : 'text-zinc-300';
  const edge = row.pick === 'YES' ? row.edge?.yes?.edgeAfterFee : row.edge?.no?.edgeAfterFee;
  const updated = `updated ${agoLabel(odds.at, now)}`;

  if (compact) return <span className="whitespace-nowrap font-sans">
    {winner && <span className="mr-1 text-emerald-300" title="Most likely bracket">★</span>}
    <strong className="text-white">{pct(row.model_yes)}</strong><span className="text-zinc-500"> vs {pct(row.market_yes)} </span>
    <span className={gapClass}>{row.conflict ? 'market disagrees' : pts(row.gap)}</span>
    {row.pick && !row.conflict && <span className="ml-1 font-semibold text-emerald-300">· {row.pick} {cents(edge)}</span>}
  </span>;

  const t = liveTemps(odds.data);
  const why = reasonsFor(ticker, odds.data);
  const valuePick = row.pick && !row.conflict ? row.pick : null;
  const green = winner || !!valuePick;
  return <div aria-label="Live odds" className={`mt-3 rounded-xl border px-3 py-2.5 ${green ? 'border-emerald-400/60 bg-emerald-400/10' : 'border-zinc-800 bg-zinc-900/60'}`}>
    {green && <p className="mb-1.5 text-xs font-bold uppercase tracking-wide text-emerald-300">{[winner && '★ Most likely bracket', valuePick && `✓ Value pick: ${valuePick}`].filter(Boolean).join(' · ')}</p>}
    {(t.now || t.high) && <div aria-label="Live temperature" className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 rounded-lg bg-zinc-950/60 px-2.5 py-1.5">
      <span className="text-sm text-zinc-300">🌡 Now <strong className="text-base tabular-nums text-white">{t.now ?? '—'}</strong>{t.nowAge !== null && <span className="text-[11px] text-zinc-500"> · {agoLabel(now - t.nowAge, now)} · {odds.data.model.current.source}</span>}</span>
      {t.high && <span className="text-xs text-zinc-400">High so far <strong className="tabular-nums text-zinc-100">{t.high}</strong></span>}
    </div>}
    <div className="grid grid-cols-3 gap-2 text-center">
      <div><p className="text-[11px] text-zinc-400">Our chance</p><strong className="text-lg tabular-nums text-white">{pct(row.model_yes)}</strong></div>
      <div><p className="text-[11px] text-zinc-400">Kalshi</p><strong className="text-lg tabular-nums text-zinc-200">{pct(row.market_yes)}</strong></div>
      <div><p className="text-[11px] text-zinc-400">Gap</p><strong className={`text-lg tabular-nums ${gapClass}`}>{row.conflict ? '—' : pts(row.gap)}</strong></div>
    </div>
    <p className="mt-1.5 text-[11px] text-zinc-400">
      {row.conflict ? 'Market strongly disagrees; it likely knows a reading we don’t. No pick.'
        : row.pick ? <span className="font-semibold text-emerald-300">Value on {row.pick} · {cents(edge)} after fees</span>
        : 'No clear edge after fees.'}
    </p>
    {why.length > 0 && <details className="mt-1.5 text-[11px] text-zinc-300" open={!!row.pick || row.conflict}>
      <summary className="cursor-pointer font-semibold text-zinc-200">Why</summary>
      <ul className="mt-1 list-disc space-y-0.5 pl-4 leading-snug">{why.map(w => <li key={w}>{w}</li>)}</ul>
    </details>}
    <p className={`mt-0.5 text-[11px] ${odds.error ? 'text-amber-300' : 'text-zinc-500'}`}>
      {odds.error ? `Refresh failed · last ${updated}` : `Live · ${updated} · ${odds.data.model?.over ? 'day ended' : `${Number(odds.data.model?.hours_left ?? 0).toFixed(1)} h left`} · ${readingsLabel(odds.data)}`}
    </p>
  </div>;
}
