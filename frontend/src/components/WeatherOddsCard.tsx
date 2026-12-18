import React from 'react';
import { weatherValue } from '../pickQuality';
import type { Market } from '../types';
import { agoLabel, useTick, useWeatherOdds } from '../weatherOddsStore';
import { pct, points, reasonsFor, weatherView } from '../oddsReasoning';

const cents = (p: number | null | undefined) => (typeof p === 'number' && Number.isFinite(p) ? Number((p * 100).toFixed(2)) + '¢' : '—');
const deg = (f: number | null | undefined) => (typeof f === 'number' && Number.isFinite(f) ? f.toFixed(1) + '°F' : '—');
const signed = (x: number | null | undefined) => (typeof x === 'number' && Number.isFinite(x) ? (x >= 0 ? '+' : '−') + Number(Math.abs(x * 100).toFixed(2)) + '¢' : '—');

export function WeatherOddsCard({ ticker, market }: { ticker: string; market?: Market }) {
  const odds = useWeatherOdds(ticker, market), now = useTick(5000);
  const data = odds?.data ?? null, error = odds?.error ?? '';
  if (error && !data) return <section aria-label="Recommended odds" className="rounded-2xl border border-amber-500/30 bg-amber-500/5 p-4 text-sm text-amber-200">Recommended odds unavailable: {error}. No estimate substituted.</section>;
  if (!data) return <section aria-label="Recommended odds" className="rounded-2xl border border-zinc-800 p-4 text-sm text-zinc-400" role="status">Calculating recommended odds from live station data and forecasts…</section>;

  // A failed refresh must not leave old prices looking live.

  const m = data.model, rh = m.running_high, fc = m.forecast;
  const row = data.contracts.find((c: any) => c.ticker === ticker);
  const view = row ? weatherView(row) : null;

  return <section aria-label="Recommended odds" className="rounded-2xl border border-sky-500/30 bg-sky-500/5 p-4 sm:p-5 space-y-3">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h3 className="text-lg font-bold text-sky-200">Recommended odds</h3>
      <span className="text-xs text-zinc-400">{error || row?.holdReason ? 'Last snapshot' : 'Live'} · updated {agoLabel(odds!.at, now)} · {data.city.name} · {data.city.station} · climate day {data.climate_day.date}</span>
    </div>

    {error && <p role="alert" className="text-xs font-semibold text-amber-300">Refresh failed ({error}). Showing the estimate from {new Date(data.retrieved).toLocaleTimeString()}.</p>}
    {data.sources?.minutetemp ? <p className="text-xs font-semibold text-emerald-300">✓ minuteTemp is the primary source: latest reading, today's high, official reports and each model's error score. NWS is used only as a backup.{m.readings === 'NWS' ? ' minuteTemp is behind or has no high for today yet, so NWS readings are filling in.' : ''}</p>
      : <p className="text-xs font-semibold text-amber-300">minuteTemp isn't available for this city right now; odds use public NWS readings and forecast models.</p>}

    {view ? <>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div className="rounded-xl bg-slate-900 p-3">
          <p className="text-xs text-slate-300">{view.side} win chance</p>
          <strong className="text-2xl text-white">{pct(view.chance)}</strong>
          <p className="text-xs text-slate-400">Model estimate</p>
        </div>
        <div className="rounded-xl bg-slate-900 p-3">
          <p className="text-xs text-slate-300">Kalshi {view.side}</p>
          <strong className="text-2xl text-white">{pct(view.market)}</strong>
          <p className="text-xs text-slate-400">Gap {row.conflict ? '—' : points(view.gap)}</p>
        </div>
        <div className="rounded-xl bg-slate-900 p-3">
          <p className="text-xs text-slate-300">Asking price</p>
          <p className="text-xl font-bold text-white">{view.side} costs {cents(view.ask)}</p>
          <p className="text-xs text-slate-400">Before fees</p>
        </div>
        <div className="rounded-xl bg-slate-900 p-3">
          <p className="text-xs text-slate-300">Edge on {view.side}</p>
          <strong className={`text-2xl ${view.pick ? 'text-emerald-300' : 'text-zinc-300'}`}>{signed(weatherValue(row)?.net)}</strong>
          <p className="text-xs text-slate-400">After fee and 0.5¢ slippage</p>
        </div>
      </div>
      <p className={'rounded-xl p-3 text-sm font-semibold ' + (view.pick ? 'bg-emerald-500/10 text-emerald-200' : row.conflict ? 'bg-amber-500/10 text-amber-200' : 'bg-zinc-800/60 text-zinc-300')}>
        {view.pick ? `Pick ${view.pick} · ${pct(view.chance)} estimated win chance`
          : row.holdReason ? `No pick. ${row.holdReason}` : row.conflict ? 'No pick. The market and model disagree sharply.' : 'No pick. No clear edge after fees.'}
      </p>
    </> : <p className="text-sm text-zinc-400">This contract is not in the current event list.</p>}

    {row && <div className="rounded-xl border border-slate-800 p-3 text-sm"><p className="mb-1 text-xs font-bold text-slate-300">Why</p><ul className="list-disc space-y-1 pl-4 text-slate-300">{reasonsFor(ticker, data).map(w => <li key={w}>{w}</li>)}</ul></div>}
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-sm">
      <div className="rounded-xl border border-slate-800 p-3"><p className="text-xs text-slate-400">High so far today</p><strong>{rh ? (Math.abs(rh.hi - rh.lo) < 0.3 ? deg(rh.point) : `${deg(rh.lo)} – ${deg(rh.hi)}`) : m.over ? '—' : 'Day not started'}</strong>{rh?.report != null && <p className="text-xs text-slate-400">NWS report so far: {rh.report}°F</p>}{m.current && <p className="text-xs text-slate-400">Now {deg(m.current.f)} ({m.current.source}) at {new Date(m.current.time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</p>}</div>
      <div className="rounded-xl border border-slate-800 p-3"><p className="text-xs text-slate-400">Forecast peak, rest of day</p><strong>{fc ? `${deg(fc.mu)} ± ${fc.sigma.toFixed(1)}` : m.over ? 'Day over' : '—'}</strong>{fc && <p className="text-xs text-slate-400">{fc.models} models, bias-corrected · spread {fc.spread.toFixed(1)}°</p>}</div>
      <div className="rounded-xl border border-slate-800 p-3"><p className="text-xs text-slate-400">Time left in climate day</p><strong>{m.over ? 'Ended (waiting on final report)' : `${m.hours_left.toFixed(1)} h`}</strong><p className="text-xs text-slate-400">Ends {new Date(data.climate_day.end).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}</p></div>
    </div>

    <details open>
      <summary className="cursor-pointer text-sm font-bold">All brackets for this day</summary>
      <div className="mt-2 overflow-x-auto"><table className="w-full text-sm">
        <thead><tr className="text-left text-xs text-slate-400"><th className="py-1 pr-2">Bracket</th><th className="pr-2">Pick</th><th className="pr-2">Win chance</th><th className="pr-2">Kalshi</th><th className="pr-2">Gap</th><th>After costs</th></tr></thead>
        <tbody>{data.contracts.map((c: any) => {
          const v = weatherView(c);
          return <tr key={c.ticker} className={'border-t border-slate-800 ' + (c.ticker === ticker ? 'bg-sky-500/10' : '')}>
            <td className="py-1.5 pr-2">{c.label}</td>
            <td className={v.pick ? 'pr-2 font-semibold text-emerald-300' : 'pr-2 text-zinc-400'}>{v.pick ?? 'No pick'}</td>
            <td className="pr-2">{v.side} {pct(v.chance)}</td>
            <td className="pr-2">{v.side} {pct(v.market)}</td>
            <td className="pr-2">{c.conflict ? '—' : points(v.gap)}</td>
            <td>{signed(weatherValue(c)?.net)}</td>
          </tr>;
        })}</tbody>
      </table></div>
    </details>

    <details>
      <summary className="cursor-pointer text-sm font-bold">How this is calculated</summary>
      <div className="mt-2 space-y-1 text-xs text-slate-400">
        <p>Final high = the higher of what the station has already recorded today and the peak still to come. The recorded part uses NWS station observations, minuteTemp and any NWS climate report so far, allowing for the ±0.9°F rounding in 5-minute readings. The peak still to come blends the forecast models below, each corrected by its measured 30-day error at this station where minuteTemp has it. The model accounts for whole-degree rounding and a possible one-degree difference between station and settlement readings. Check the exchange rules for the official source.</p>
        {(m.models || []).map((x: any) => <p key={x.id}>{x.label}: {deg(x.max)} (bias {x.bias >= 0 ? '+' : ''}{x.bias.toFixed(1)}° {x.biasSource}, MAE {x.mae.toFixed(1)}°)</p>)}
        <p>Sources: {Object.entries(data.sources ?? {}).map(([k, v]) => `${k.replace(/_/g, ' ')} ${v ? '✓' : '✗'}`).join(' · ')}</p>
        {(m.warnings || []).map((w: string) => <p key={w} className="text-amber-300">{w}</p>)}
        <p>Updated {new Date(data.retrieved).toLocaleTimeString()} · refreshes every 15 seconds; the model is recomputed with the time left on every refresh.</p>
      </div>
    </details>
    <p className="text-xs text-zinc-500">{data.disclaimer}</p>
  </section>;
}
