import React from 'react';
import { agoLabel, useTick, useWeatherOdds } from '../weatherOddsStore';
import { liveTemps, pct, points, readingsLabel, reasonsFor, weatherView } from '../oddsReasoning';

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
  const { pick, side, chance, market, gap, edge } = weatherView(row);
  const gapClass = row.conflict || gap === null ? 'text-zinc-400' : gap >= 0.03 ? 'text-emerald-300' : gap <= -0.03 ? 'text-rose-300' : 'text-zinc-300';
  const updated = `updated ${agoLabel(odds.at, now)}`;

  if (compact) return <span className="whitespace-nowrap font-sans">
    <strong className={pick ? 'text-emerald-300' : 'text-zinc-300'}>{pick ? `Pick ${side}` : 'No pick · YES'} {pct(chance)}</strong>
    <span className="text-zinc-400"> vs Kalshi {pct(market)} </span>
    <span className={gapClass}>{row.conflict ? 'market disagrees' : points(gap)}</span>
    {pick && edge && <span className="ml-1 font-semibold text-emerald-300">· {cents(edge.edgeAfterFee)} after fees</span>}
  </span>;

  const t = liveTemps(odds.data);
  const why = reasonsFor(ticker, odds.data);
  return <div aria-label="Live odds" className={`mt-3 rounded-xl border px-3 py-2.5 ${pick ? 'border-emerald-400/60 bg-emerald-400/10' : 'border-zinc-800 bg-zinc-900/60'}`}>
    <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
      <strong className={pick ? 'text-base text-emerald-300' : 'text-sm text-zinc-300'}>{pick ? `Pick ${pick}` : 'No pick'}</strong>
      <span className="text-xs text-zinc-300"><strong className="text-xl tabular-nums text-white">{pct(chance)}</strong> {pick ? 'est. chance to win' : 'YES chance'}</span>
    </div>
    <div className="flex flex-wrap justify-between gap-1 text-xs text-zinc-300">
      <span>Kalshi {side} estimate <strong className="tabular-nums text-white">{pct(market)}</strong></span>
      <span>Gap <strong className={`tabular-nums ${gapClass}`}>{row.conflict ? '—' : points(gap)}</strong></span>
    </div>
    <p className="my-2 text-xs text-zinc-400">
      {row.conflict ? 'The model and market disagree sharply.'
        : pick && edge ? <span className="font-semibold text-emerald-300">Estimated edge on {pick} · {cents(edge.edgeAfterFee)} after fees</span>
        : pick ? 'Edge unavailable' : 'No clear edge after fees.'}
    </p>
    {(t.now || t.high) && <div aria-label="Live temperature" className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 rounded-lg bg-zinc-950/60 px-2.5 py-1.5">
      <span className="text-sm text-zinc-300">🌡 Now <strong className="text-base tabular-nums text-white">{t.now ?? '—'}</strong>{t.nowAge !== null && <span className="text-[11px] text-zinc-500"> · {agoLabel(now - t.nowAge, now)} · {odds.data.model.current.source}</span>}</span>
      {t.high && <span className="text-xs text-zinc-400">High so far <strong className="tabular-nums text-zinc-100">{t.high}</strong></span>}
    </div>}
    {why.length > 0 && <details className="mt-1.5 text-[11px] text-zinc-300" open={!!pick || row.conflict}>
      <summary className="cursor-pointer font-semibold text-zinc-200">Why</summary>
      <ul className="mt-1 list-disc space-y-0.5 pl-4 leading-snug">{why.map(w => <li key={w}>{w}</li>)}</ul>
    </details>}
    <p className={`mt-0.5 text-[11px] ${odds.error ? 'text-amber-300' : 'text-zinc-500'}`}>
      {odds.error ? `Refresh failed · last ${updated}` : `Live · ${updated} · ${odds.data.model?.over ? 'day ended' : `${Number(odds.data.model?.hours_left ?? 0).toFixed(1)} h left`} · ${readingsLabel(odds.data)}`}
    </p>
  </div>;
}
