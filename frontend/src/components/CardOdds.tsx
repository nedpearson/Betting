import React from 'react';
import { minuteHistoryCount, weatherResearch } from '../weatherBoard';
import type { Market } from '../types';
import { weatherValidationReason, weatherValue } from '../pickQuality';
import { agoLabel, useTick, useWeatherOdds } from '../weatherOddsStore';
import { liveTemps, pct, points, readingsLabel, reasonsFor, weatherView } from '../oddsReasoning';

const cents = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? (x >= 0 ? '+' : '−') + Number(Math.abs(x * 100).toFixed(2)) + '¢' : '—');

/** Live model odds for a weather market. Information only. `compact` fits a table cell. */
export function CardOdds({ ticker, compact = false, snapshot }: { ticker: string; compact?: boolean; snapshot?: Market }) {
  const odds = useWeatherOdds(ticker, snapshot);
  const now = useTick(5000);
  if (!odds) return compact ? <span className="text-zinc-600">—</span> : null;
  if (odds.loading) return compact ? <span className="text-zinc-500">…</span> : <p className="mt-3 rounded-xl bg-zinc-900 px-3 py-2 text-xs text-zinc-400" role="status">Loading weather estimate…</p>;
  if (!odds.data) return compact ? <span className="text-amber-300">unavailable</span> : <p className="mt-3 rounded-xl bg-amber-500/5 px-3 py-2 text-xs text-amber-300">Weather estimate unavailable right now.</p>;
  const unvalidated = weatherValidationReason(odds.data);
  const found = odds.data.contracts.find((c: any) => c.ticker === ticker);
  const row = found && unvalidated ? { ...found, pick: null, holdReason: found.holdReason || unvalidated } : found;
  if (!row) return compact ? <span className="text-zinc-600">—</span> : null;
  const { pick, side, chance, market, gap } = weatherView(row);
  const value = unvalidated ? null : weatherValue(row);
  const gapClass = row.holdReason || row.conflict || gap === null ? 'text-zinc-400' : gap >= 0.03 ? 'text-emerald-300' : gap <= -0.03 ? 'text-rose-300' : 'text-zinc-300';
  const updated = `updated ${agoLabel(odds.at, now)}`;

  const {estimate,source} = weatherResearch(ticker,odds.data);
  if (estimate) {
    const e = estimate;
    const history = minuteHistoryCount(odds.data);
    const title = e.pass ? 'PASS' : 'Lean '+e.lean;
    if (compact) return <span className="text-sky-200">{title} · {pct(e.chance)} {e.lean} · {cents(e.net)} net · Research only</span>;
    return <div aria-label="Live odds" className="mt-3 space-y-1.5 rounded-xl border border-slate-700 bg-slate-900/60 px-3 py-3 text-xs text-slate-300">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong className={'text-base '+(e.pass?'text-slate-300':e.lean==='YES'?'text-teal-200':'text-orange-200')}>{title}</strong>
        <strong className="text-sm text-white">{cents(e.net)} net after costs</strong>
      </div>
      <p>{e.lean} · {pct(e.chance)} model estimate vs {Number((100*e.ask).toFixed(2))}¢ ask + {Number((100*(e.cost-e.ask)).toFixed(2))}¢ estimated costs</p>
      {e.pass && <p className="text-amber-200">{e.pass}</p>}
      {source==='Day-ahead' && <p>{history ? 'MinuteTemp history · '+history+(history===1?' model adjusted':' models adjusted') : 'Public forecast'} · Forecast high {odds.data.model.forecast.mu.toFixed(1)}°F</p>}
      <p>{source}{source==='MinuteTemp' ? ' high '+odds.data.minute_board.high_f.toFixed(1)+'°F' : ''} · Research only · {updated}</p>
    </div>;
  }
  if (compact && row.holdReason) return <span className="text-zinc-400">{row.researchUsable === false ? 'Estimate unavailable · ' : unvalidated ? `Research YES estimate ${pct(chance)} · ` : 'No pick · '}{row.holdReason}</span>;
  if (compact) return <span className="whitespace-nowrap font-sans">
    <strong className={pick ? 'text-emerald-300' : 'text-zinc-300'}>{pick ? `Pick ${side}` : 'No pick · YES'} {pct(chance)}</strong>
    <span className="text-zinc-400"> vs quote midpoint {pct(market)} </span>
    <span className={gapClass}>{row.conflict ? 'market disagrees' : points(gap)}</span>
    {pick && value && <span className="ml-1 font-semibold text-emerald-300">· {cents(value.net)} after costs</span>}
  </span>;

  const t = liveTemps(odds.data);
  const why = reasonsFor(ticker, odds.data);
  const highConflict = row.researchUsable && odds.data.model.minute_high_conflict;
  return <div aria-label="Live odds" className={`mt-3 rounded-xl border px-3 py-2.5 ${pick ? 'border-emerald-400/60 bg-emerald-400/10' : 'border-zinc-800 bg-zinc-900/60'}`}>
    <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
      <strong className={pick ? 'text-base text-emerald-300' : 'text-sm text-zinc-300'}>{pick ? `Pick ${pick}` : row.researchUsable === false ? 'Estimate unavailable · No pick' : unvalidated ? 'Research only · No pick' : 'No pick'}</strong>
      <span className="text-xs text-zinc-300"><strong className="text-xl tabular-nums text-white">{pct(chance)}</strong> {pick ? 'est. chance to win' : 'model YES estimate'}</span>
    </div>
    <div className="flex flex-wrap justify-between gap-1 text-xs text-zinc-300">
      <span>Kalshi {side} quote midpoint <strong className="tabular-nums text-white">{pct(market)}</strong></span>
      <span>{unvalidated ? 'Model − quote' : 'Gap'} <strong className={`tabular-nums ${gapClass}`}>{row.conflict || highConflict ? '—' : points(gap)}</strong></span>
    </div>
    <p className="my-2 text-xs text-zinc-400">
      {highConflict && <span className="block text-amber-200">MinuteTemp rounds to {highConflict.rounded}°F. The {highConflict.source} station report shows {highConflict.report}°F. The readings may cover different times.</span>}
      {row.holdReason ? <span className="text-amber-200">{row.holdReason}</span>
        : row.conflict ? 'The model and market disagree sharply.'
        : pick && value ? <span className="font-semibold text-emerald-300">Estimated edge on {pick} · {cents(value.net)} after costs</span>
        : pick ? 'Edge unavailable' : 'No clear edge after fees.'}
    </p>
    {value && <p className="mb-2 text-xs text-zinc-200">One contract · {Number((value.cost * 100).toFixed(2))}¢ including a conservative whole-cent fee allowance and 0.5¢ slippage buffer · {value.likelyWinner ? 'More likely to win' : 'Win chance 50% or less'}</p>}
    {(t.now || t.high) && <div aria-label="Live temperature" className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 rounded-lg bg-zinc-950/60 px-2.5 py-1.5">
      <span className="text-sm text-zinc-300">🌡 Now <strong className="text-base tabular-nums text-white">{t.now ?? '—'}</strong>{t.nowAge !== null && <span className="text-[11px] text-zinc-500"> · {agoLabel(now - t.nowAge, now)} · {odds.data.model.current.source}</span>}</span>
      {t.high && <span className="text-xs text-zinc-400">Estimated high so far <strong className="tabular-nums text-zinc-100">{t.high}</strong></span>}
    </div>}
    {why.length > 0 && <details className="mt-1.5 text-[11px] text-zinc-300" open={!!pick || row.conflict}>
      <summary className="cursor-pointer font-semibold text-zinc-200">Why</summary>
      <ul className="mt-1 list-disc space-y-0.5 pl-4 leading-snug">{why.map(w => <li key={w}>{w}</li>)}</ul>
    </details>}
    <p className={`mt-0.5 text-[11px] ${odds.error ? 'text-amber-300' : 'text-zinc-500'}`}>
      {odds.error ? `Refresh failed · last ${updated}` : `${row.holdReason ? 'Snapshot' : 'Live'} · ${updated} · ${odds.data.model?.over ? 'day ended' : `${Number(odds.data.model?.hours_left ?? 0).toFixed(1)} h left`} · ${readingsLabel(odds.data)}`}
    </p>
  </div>;
}
