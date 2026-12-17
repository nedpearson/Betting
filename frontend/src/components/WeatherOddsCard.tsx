import React, { useEffect, useState } from 'react';

const pct = (p: number | null | undefined) => (typeof p === 'number' && Number.isFinite(p) ? (p * 100).toFixed(p < 0.1 || p > 0.9 ? 1 : 0) + '%' : '—');
const cents = (p: number | null | undefined) => (typeof p === 'number' && Number.isFinite(p) ? Math.round(p * 100) + '¢' : '—');
const deg = (f: number | null | undefined) => (typeof f === 'number' && Number.isFinite(f) ? f.toFixed(1) + '°F' : '—');
const pts = (x: number | null | undefined) => (typeof x === 'number' && Number.isFinite(x) ? (x >= 0 ? '+' : '−') + Math.abs(x * 100).toFixed(1) + ' pts' : '—');
const signed = (x: number | null | undefined) => (typeof x === 'number' && Number.isFinite(x) ? (x >= 0 ? '+' : '−') + Math.abs(Math.round(x * 100)) + '¢' : '—');

function bestEdge(row: any): { side: 'YES' | 'NO'; e: any } | null {
  const y = row?.edge?.yes, n = row?.edge?.no;
  if (!y && !n) return null;
  if (!n || (y && y.edgeAfterFee >= n.edgeAfterFee)) return { side: 'YES', e: y };
  return { side: 'NO', e: n };
}

export function WeatherOddsCard({ ticker }: { ticker: string }) {
  const [data, setData] = useState<any>(null), [error, setError] = useState(''), [tick, setTick] = useState(0);
  useEffect(() => { const t = setInterval(() => setTick(x => x + 1), 60000); return () => clearInterval(t); }, []);
  useEffect(() => {
    const c = new AbortController();
    fetch('/api/markets?' + new URLSearchParams({ view: 'weather_odds', ticker }), { cache: 'no-store', signal: c.signal })
      .then(async r => { const d = await r.json().catch(() => null); if (!r.ok || !d?.model) throw Error(d?.error || 'Unavailable'); return d; })
      .then(d => { if (!c.signal.aborted) { setData(d); setError(''); } })
      .catch(e => { if (!c.signal.aborted) setError(e?.message || 'Unavailable'); });
    return () => c.abort();
  }, [ticker, tick]);

  if (error && !data) return <section aria-label="Recommended odds" className="rounded-2xl border border-amber-500/30 bg-amber-500/5 p-4 text-sm text-amber-200">Recommended odds unavailable: {error}. No estimate substituted.</section>;
  if (!data) return <section aria-label="Recommended odds" className="rounded-2xl border border-zinc-800 p-4 text-sm text-zinc-400" role="status">Calculating recommended odds from live station data and forecasts…</section>;

  // A failed refresh must not leave old prices looking live.
  const ageMin = (Date.now() - Date.parse(data.retrieved)) / 60000;
  if (error && ageMin > 3) return <section aria-label="Recommended odds" className="rounded-2xl border border-amber-500/30 bg-amber-500/5 p-4 text-sm text-amber-200">Recommended odds unavailable: {error}. Last good estimate is {Math.round(ageMin)} min old and has been hidden.</section>;

  const m = data.model, rh = m.running_high, fc = m.forecast;
  const row = data.contracts.find((c: any) => c.ticker === ticker);
  const best = row ? bestEdge(row) : null;
  const value = row?.pick ? best : null;

  return <section aria-label="Recommended odds" className="rounded-2xl border border-sky-500/30 bg-sky-500/5 p-4 sm:p-5 space-y-3">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h3 className="text-lg font-bold text-sky-200">Recommended odds</h3>
      <span className="text-xs text-zinc-400">{data.city.name} · {data.city.station} · climate day {data.climate_day.date}</span>
    </div>

    {error && <p role="alert" className="text-xs font-semibold text-amber-300">Refresh failed ({error}). Showing the estimate from {new Date(data.retrieved).toLocaleTimeString()}.</p>}
    {data.sources?.minutetemp ? <p className="text-xs font-semibold text-emerald-300">✓ Using your live minuteTemp station feed (latest reading, climate-day high, NWS reports and per-model error scores), plus NWS and forecast models.</p>
      : ['nyc','chi','mia','lax'].includes(data.city.key) ? <p className="text-xs font-semibold text-amber-300">minuteTemp feed unavailable right now; odds use public NWS data and forecast models only.</p>
      : <p className="text-xs text-zinc-400">minuteTemp doesn't cover this city; odds use public NWS data and forecast models.</p>}

    {row ? <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
      <div className="rounded-xl bg-slate-900 p-3"><p className="text-xs text-slate-400">Our YES chance</p><strong className="text-2xl text-white">{pct(row.model_yes)}</strong><p className="text-xs text-slate-400">fair price {cents(row.model_yes)}</p></div>
      <div className="rounded-xl bg-slate-900 p-3"><p className="text-xs text-slate-400">Kalshi's YES chance</p><strong className="text-2xl text-white">{pct(row.market_yes)}</strong><p className="text-xs text-slate-400">gap {pts(row.gap)} · YES costs {cents(row.yes_ask)}</p></div>
      <div className="rounded-xl bg-slate-900 p-3"><p className="text-xs text-slate-400">Edge on YES</p><strong className={'text-2xl ' + ((row.edge?.yes?.edgeAfterFee ?? -1) > 0 ? 'text-emerald-300' : 'text-zinc-300')}>{signed(row.edge?.yes?.edgeAfterFee)}</strong><p className="text-xs text-slate-400">per contract, after fee</p></div>
      <div className="rounded-xl bg-slate-900 p-3"><p className="text-xs text-slate-400">Edge on NO</p><strong className={'text-2xl ' + ((row.edge?.no?.edgeAfterFee ?? -1) > 0 ? 'text-emerald-300' : 'text-zinc-300')}>{signed(row.edge?.no?.edgeAfterFee)}</strong><p className="text-xs text-slate-400">NO costs {cents(row.no_ask)}</p></div>
    </div> : <p className="text-sm text-zinc-400">This contract is not in the current event list.</p>}

    {row && <p className={'rounded-xl p-3 text-sm font-semibold ' + (value ? 'bg-emerald-500/10 text-emerald-200' : row.conflict ? 'bg-amber-500/10 text-amber-200' : 'bg-zinc-800/60 text-zinc-300')}>
      {row.conflict ? 'The market is nearly settled and strongly disagrees with the model. It most likely knows a reading the model has not seen, so no edge is flagged.' : value ? `Model sees value on ${value.side}: about ${signed(value.e.edgeAfterFee)} per $1 contract after fees (${Math.round(value.e.roi * 100)}% expected return). Information only.` : 'No clear edge here (under 3¢ after fees). Price looks fair to the model.'}
    </p>}

    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-sm">
      <div className="rounded-xl border border-slate-800 p-3"><p className="text-xs text-slate-400">High so far today</p><strong>{rh ? (Math.abs(rh.hi - rh.lo) < 0.3 ? deg(rh.point) : `${deg(rh.lo)} – ${deg(rh.hi)}`) : m.over ? '—' : 'Day not started'}</strong>{rh?.report != null && <p className="text-xs text-slate-400">NWS report so far: {rh.report}°F</p>}{m.current && <p className="text-xs text-slate-400">Now {deg(m.current.f)} ({m.current.source}) at {new Date(m.current.time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</p>}</div>
      <div className="rounded-xl border border-slate-800 p-3"><p className="text-xs text-slate-400">Forecast peak, rest of day</p><strong>{fc ? `${deg(fc.mu)} ± ${fc.sigma.toFixed(1)}` : m.over ? 'Day over' : '—'}</strong>{fc && <p className="text-xs text-slate-400">{fc.models} models, bias-corrected · spread {fc.spread.toFixed(1)}°</p>}</div>
      <div className="rounded-xl border border-slate-800 p-3"><p className="text-xs text-slate-400">Time left in climate day</p><strong>{m.over ? 'Ended (waiting on final report)' : `${m.hours_left.toFixed(1)} h`}</strong><p className="text-xs text-slate-400">Ends {new Date(data.climate_day.end).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}</p></div>
    </div>

    <details open>
      <summary className="cursor-pointer text-sm font-bold">All brackets for this day</summary>
      <div className="mt-2 overflow-x-auto"><table className="w-full text-sm">
        <thead><tr className="text-left text-xs text-slate-400"><th className="py-1 pr-2">Bracket</th><th className="pr-2">Our chance</th><th className="pr-2">Kalshi</th><th className="pr-2">Gap</th><th>Best edge</th></tr></thead>
        <tbody>{data.contracts.map((c: any) => { const b = bestEdge(c); return <tr key={c.ticker} className={'border-t border-slate-800 ' + (c.ticker === ticker ? 'bg-sky-500/10' : '')}>
          <td className="py-1.5 pr-2">{c.label}</td><td className="pr-2">{pct(c.model_yes)}</td><td className="pr-2">{pct(c.market_yes)}</td><td className="pr-2">{pts(c.gap)}</td>
          <td className={c.pick ? 'text-emerald-300 font-semibold' : 'text-zinc-400'}>{c.conflict ? 'market disagrees' : b && b.e ? `${b.side} ${signed(b.e.edgeAfterFee)}` : '—'}</td></tr>; })}</tbody>
      </table></div>
    </details>

    <details>
      <summary className="cursor-pointer text-sm font-bold">How this is calculated</summary>
      <div className="mt-2 space-y-1 text-xs text-slate-400">
        <p>Final high = the higher of what the station has already recorded today and the peak still to come. The recorded part uses NWS station observations, minuteTemp and any NWS climate report so far, allowing for the ±0.9°F rounding in 5-minute readings. The peak still to come blends the forecast models below, each corrected by its measured 30-day error at this station where minuteTemp has it. Kalshi settles on a whole °F from the NWS climate report, so each bracket covers ±0.5°.</p>
        {(m.models || []).map((x: any) => <p key={x.id}>{x.label}: {deg(x.max)} (bias {x.bias >= 0 ? '+' : ''}{x.bias.toFixed(1)}° {x.biasSource}, MAE {x.mae.toFixed(1)}°)</p>)}
        <p>Sources: {Object.entries(data.sources).map(([k, v]) => `${k.replace(/_/g, ' ')} ${v ? '✓' : '✗'}`).join(' · ')}</p>
        {(m.warnings || []).map((w: string) => <p key={w} className="text-amber-300">{w}</p>)}
        <p>Updated {new Date(data.retrieved).toLocaleTimeString()} · refreshes every minute.</p>
      </div>
    </details>
    <p className="text-xs text-zinc-500">{data.disclaimer}</p>
  </section>;
}
