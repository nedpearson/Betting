import React from 'react';
import { weatherValidationReason, weatherValue } from '../pickQuality';
import { minuteHistoryCount, weatherResearch } from '../weatherBoard';
import { cityForTicker, minuteCities } from '../weatherOdds';
import { AstraComparison, WeatherDecision, WeatherShortlist, signedNet, type WeatherHighlights } from './WeatherDecision';
import type { Market } from '../types';
import { agoLabel, useTick, useWeatherOdds } from '../weatherOddsStore';
import { forecastAdjustmentSummary, pct, points, reasonsFor, weatherView } from '../oddsReasoning';

const cents = (p: number | null | undefined) => (typeof p === 'number' && Number.isFinite(p) ? Number((p * 100).toFixed(2)) + '¢' : '—');
const deg = (f: number | null | undefined) => (typeof f === 'number' && Number.isFinite(f) ? f.toFixed(1) + '°F' : '—');
const signed = (x: number | null | undefined) => (typeof x === 'number' && Number.isFinite(x) ? (x >= 0 ? '+' : '−') + Number(Math.abs(x * 100).toFixed(2)) + '¢' : '—');

const probability = (p: unknown): p is number => typeof p === 'number' && p >= 0 && p <= 1;

function MinuteImpact({row, model, usable}: {
  row: {label: string; model_yes: number | null; without_minutetemp_yes?: number; conflict: boolean; researchUsable: boolean};
  model: {readings: string; minute_high_conflict?: {rounded: number; report: number; source: string}};
  usable: boolean;
}) {
  const conflict = model.minute_high_conflict;
  if (conflict) return <p className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-sm text-amber-200">
    High readings disagree. MinuteTemp rounds to {conflict.rounded}°F and the latest {conflict.source} report
    shows {conflict.report}°F. They may cover different times. Comparison withheld.
  </p>;
  const before = row.without_minutetemp_yes, after = row.model_yes;
  if (model.readings !== 'minuteTemp' || !row.researchUsable || row.conflict) return null;
  if (!usable) return <p className="text-xs text-slate-300">MinuteTemp supplies the high. A public-only comparison needs complete National Weather Service observations for the same station day.</p>;
  if (!probability(before) || !probability(after))
    return <p className="text-xs text-slate-300">The public-only model did not return a matching estimate for this bracket and quote.</p>;
  return <section aria-label="MinuteTemp impact" className="space-y-2 rounded-xl border border-sky-500/30 p-3 [overflow-wrap:anywhere]">
    <h4 className="text-sm font-semibold text-sky-200">MinuteTemp impact · YES for {row.label}</h4>
    <dl className="grid grid-cols-3 gap-2 text-xs text-slate-300">
      <div><dt>Public only</dt><dd className="text-base font-bold text-white">{pct(before)}</dd></div>
      <div><dt>With MinuteTemp</dt><dd className="text-base font-bold text-white">{pct(after)}</dd></div>
      <div><dt>Change</dt><dd className="text-base font-bold text-white">{points(after - before)}</dd></div>
    </dl>
    <p className="text-xs text-slate-400">Same public inputs and cutoff. MinuteTemp supplies the observed high and can adjust forecast weights and bias. Accuracy requires settled results.</p>
  </section>;
}

export function WeatherOddsCard({ ticker, market, highlights }: { ticker: string; market?: Market; highlights?:WeatherHighlights }) {
  const odds = useWeatherOdds(ticker, market), now = useTick(5000);
  const data = odds?.data ?? null, error = odds?.error ?? '';
  const station = odds?.station;
  const reading = station && <section aria-label="MinuteTemp observation" className="flex flex-wrap items-baseline gap-x-4 gap-y-1 rounded-xl border border-teal-400/30 bg-teal-400/5 px-3 py-2.5 text-sm tabular-nums">
    <strong className="text-teal-200">MinuteTemp · {cityForTicker(ticker)?.station} · {station.day}</strong>
    <span className="text-white">Now <b>{deg(station.temperature_f)}</b></span>
    <span className="text-white">High <b>{deg(station.high_f)}</b></span>
    <span className="text-xs text-slate-300">Observed {agoLabel(Date.parse(station.time))}</span>
  </section>;
  if (error && !data) return <section aria-label="Weather estimates" className="rounded-2xl border border-amber-500/30 bg-amber-500/5 p-4 text-sm text-amber-200">{reading}<p>Weather estimate unavailable. {error}</p></section>;
  if (!data) return <section aria-label="Weather estimates" className="rounded-2xl border border-zinc-800 p-4 text-sm text-zinc-400" role="status">Calculating a weather estimate from station data and forecasts…</section>;

  const m = data.model, rh = m.running_high, fc = m.forecast;
  const unvalidated = weatherValidationReason(data);
  const found = data.contracts.find((c: any) => c.ticker === ticker);
  const row = found && unvalidated ? { ...found, pick: null, holdReason: found.holdReason || unvalidated } : found;
  const view = row ? weatherView(row) : null;
  const {estimate,source,hold} = weatherResearch(ticker,data);
  const privateStation = minuteCities.some(key=>key===data.city.key);
  const future = Date.now() < Date.parse(data.climate_day.start);
  const history = future ? minuteHistoryCount(data) : 0;
  const publicYes = row?.without_minutetemp_yes;
  const publicChance = history && estimate && probability(publicYes) ? (estimate.lean==='YES' ? publicYes : 1-publicYes) : null;
  const leaders = (highlights?.leaders || []).filter(g=>g.ticker !== ticker || (
    estimate && !estimate.pass && source===(highlights?.ahead?'Day-ahead':'MinuteTemp') && g.lean===estimate.lean && g.net===estimate.net && g.ask===estimate.ask));
  const rankOf = (key:string) => leaders.findIndex(g=>g.ticker===key)+1;
  const why = reasonsFor(ticker,data);

  return <section aria-label="Weather estimates" className="rounded-2xl border border-sky-500/30 bg-sky-500/5 p-4 sm:p-5 space-y-3">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <h3 className="text-lg font-bold text-sky-200">{unvalidated ? 'Weather research' : 'Model odds'}</h3>
      <span className="text-xs text-zinc-400">{error ? 'Last snapshot' : future ? 'Day-ahead forecast' : 'Weather model'} · updated {agoLabel(odds!.at, now)} · {data.city.name} · {data.city.station} · climate day {data.climate_day.date}</span>
    </div>

    {error && <p role="alert" className="text-xs font-semibold text-amber-300">Refresh failed ({error}). Showing the estimate from {new Date(data.retrieved).toLocaleTimeString()}.</p>}
    {reading}
    {future ? <p className="text-sm text-slate-300">
      {station ? 'Today’s high is excluded. ' : history ? 'No fresh station reading. ' : ''}
      Observations for {data.climate_day.date} start {new Date(data.climate_day.start).toLocaleString([], {month:'short', day:'numeric', hour:'numeric', minute:'2-digit', timeZoneName:'short'})}.
    </p>
      : !privateStation ? <p className="text-xs text-slate-300">MinuteTemp does not cover this station. This estimate uses public observations and forecasts.</p>
      : data.minute_hold ? null : m.readings === 'NWS' ? <p className="text-xs text-slate-300">Using NWS observations. A current MinuteTemp high is unavailable for this station day.</p> : null}

    {future && estimate && <p className="text-sm text-sky-200">
      {history ? 'MinuteTemp history adjusted '+history+(history===1?' model':' models')+' for this station.' : 'Public forecast only.'}
      {publicChance !== null && ' '+estimate.lean+' moved from '+pct(publicChance)+' to '+pct(estimate.chance)+' ('+points(estimate.chance-publicChance)+').'}
    </p>}
    {estimate ? <WeatherDecision value={estimate} source={source!} label={row.label}
      high={source==='MinuteTemp' ? data.minute_board?.high_f : undefined} rank={rankOf(ticker)} why={why}/>
    : hold && (data.terms_verified !== undefined || data.minute_board) ?
      <div className="rounded-xl border border-amber-400/30 bg-amber-400/5 p-3 text-sm text-amber-100">
        <strong>PASS</strong> · {hold}
        {probability(row.model_yes) && <p className="mt-1 text-slate-300">Model YES {pct(row.model_yes)} · Kalshi midpoint {pct(row.market_yes)} · Edge withheld</p>}
      </div>
    : view ? <>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div className="rounded-xl bg-slate-900 p-3">
          <p className="text-xs text-slate-300">{view.side} {unvalidated ? 'research estimate' : 'win chance'}</p>
          <strong className="text-2xl text-white">{pct(view.chance)}</strong>
          <p className="text-xs text-slate-400">{unvalidated ? 'Not validated for trading' : 'Model estimate'}</p>
        </div>
        <div className="rounded-xl bg-slate-900 p-3">
          <p className="text-xs text-slate-300">Kalshi {view.side} quote midpoint</p>
          <strong className="text-2xl text-white">{pct(view.market)}</strong>
          <p className="text-xs text-slate-400">{unvalidated ? 'Model − quote' : 'Gap'} {row.conflict || m.minute_high_conflict ? '—' : points(view.gap)}</p>
        </div>
        <div className="rounded-xl bg-slate-900 p-3">
          <p className="text-xs text-slate-300">Asking price</p>
          <p className="text-xl font-bold text-white">{view.side} costs {cents(view.ask)}</p>
          <p className="text-xs text-slate-400">Before fees</p>
        </div>
        <div className="rounded-xl bg-slate-900 p-3">
          <p className="text-xs text-slate-300">{unvalidated ? 'Validated edge' : `Edge on ${view.side}`}</p>
          <strong className={`text-2xl ${view.pick ? 'text-emerald-300' : 'text-zinc-300'}`}>{unvalidated ? 'Unavailable' : signed(weatherValue(row)?.net)}</strong>
          <p className="text-xs text-slate-400">{unvalidated ? 'Research difference only' : 'After conservative fee and slippage allowances'}</p>
        </div>
      </div>
      <p className={'rounded-xl p-3 text-sm font-semibold ' + (view.pick ? 'bg-emerald-500/10 text-emerald-200' : row.conflict ? 'bg-amber-500/10 text-amber-200' : 'bg-zinc-800/60 text-zinc-300')}>
        {view.pick ? `Pick ${view.pick} · ${pct(view.chance)} estimated win chance`
          : hold ? `PASS · ${hold}` : row.holdReason ? `No pick. ${row.holdReason}` : row.conflict ? 'No pick. The market and model disagree sharply.' : 'No pick. No clear edge after fees.'}
      </p>
    </> : <p className="text-sm text-zinc-400">This contract is not in the current event list.</p>}

    {highlights && privateStation && !future && <AstraComparison scan={source==='MinuteTemp' ? highlights.astra : undefined}
      station={data.city.station} ticker={ticker} now={Date.now()} openScans={highlights.openScans}/>}
    {highlights && <WeatherShortlist highlights={{...highlights,leaders}} ticker={ticker}/>}
    {row && !future && (!hold || m.minute_high_conflict) && !m.public_high_conflict && data.sources?.minutetemp && m.readings && <MinuteImpact row={row} model={m} usable={!error && data.nws_coverage?.status === 'complete'}/>}
    {!estimate && row && why.length > 0 && <div className="rounded-xl border border-slate-800 p-3 text-sm"><p className="mb-1 text-xs font-bold text-slate-300">Why</p><ul className="list-disc space-y-1 pl-4 text-slate-300">{why.map(w => <li key={w}>{w}</li>)}</ul></div>}
    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-sm">
      <div className="rounded-xl border border-slate-800 p-3"><p className="text-xs text-slate-400">{future ? 'Contract date' : 'Estimated high so far today'}</p><strong>{future ? data.climate_day.date : rh ? (Math.abs(rh.hi - rh.lo) < 0.3 ? deg(rh.point) : `${deg(rh.lo)} – ${deg(rh.hi)}`) : '—'}</strong>{rh?.report != null && <p className="text-xs text-slate-400">NWS report so far: {rh.report}°F</p>}{!future && !station && m.current && !data.minute_hold && <p className="text-xs text-slate-400">Now {deg(m.current.f)} ({m.current.source}) at {new Date(m.current.time).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</p>}</div>
      <div className="rounded-xl border border-slate-800 p-3"><p className="text-xs text-slate-400">{future ? 'Forecast daily high' : 'Forecast peak, rest of day'}</p><strong>{fc ? `${deg(fc.mu)} ± ${fc.sigma.toFixed(1)}` : m.over ? 'Day over' : '—'}</strong>{fc && <p className="text-xs text-slate-400">{fc.models} models · spread {fc.spread.toFixed(1)}° · {forecastAdjustmentSummary(m)}</p>}</div>
      <div className="rounded-xl border border-slate-800 p-3"><p className="text-xs text-slate-400">Time left in climate day</p><strong>{m.over ? 'Ended (waiting on final report)' : `${m.hours_left.toFixed(1)} h`}</strong><p className="text-xs text-slate-400">Ends {new Date(data.climate_day.end).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}</p></div>
    </div>

    <details open>
      <summary className="cursor-pointer text-sm font-bold">All brackets for this day</summary>
      <div className="mt-2 overflow-x-auto"><table className="w-full text-sm">
        <thead><tr className="text-left text-xs text-slate-400"><th className="py-1 pr-2">Bracket</th><th className="pr-2">{unvalidated ? 'Lean' : 'Pick'}</th><th className="pr-2">{unvalidated ? 'Model estimate' : 'Win chance'}</th><th className="pr-2">Quote midpoint</th><th className="pr-2">{unvalidated ? 'Difference' : 'Gap'}</th><th>Net after costs</th></tr></thead>
        <tbody>{data.contracts.map((source: any) => {
          const c = unvalidated ? { ...source, pick: null } : source;
          const v = weatherView(c);
          const r = weatherResearch(c.ticker,data);
          const ev = r.estimate;
          if (ev) {
            const no = ev.lean === 'NO';
            const rank = rankOf(c.ticker);
            return <tr key={c.ticker} className={'border-t border-slate-800 tabular-nums '+(c.ticker===ticker ? 'bg-sky-500/15' : rank ? 'bg-sky-400/5' : '')}>
              <td className="py-2 pr-2">{rank > 0 && <b className="text-sky-200">#{rank} </b>}{c.label}</td>
              <td className={'pr-2 font-semibold '+(ev.pass ? 'text-slate-300' : no ? 'text-orange-200' : 'text-teal-200')}>{ev.pass ? 'PASS' : ev.lean}</td>
              <td className="pr-2">{ev.lean} {pct(ev.chance)}</td>
              <td className="pr-2">{ev.lean} {pct(no ? 1-c.market_yes : c.market_yes)}</td>
              <td className="pr-2">{points(no ? -c.gap : c.gap)}</td>
              <td>{signedNet(ev.net)}</td>
            </tr>;
          }
          return <tr key={c.ticker} className={'border-t border-slate-800 ' + (c.ticker === ticker ? 'bg-sky-500/10' : '')}>
            <td className="py-1.5 pr-2">{c.label}</td>
            <td className={v.pick ? 'pr-2 font-semibold text-emerald-300' : 'pr-2 text-zinc-400'}>{v.pick ?? 'No pick'}{r.hold && <span className="block max-w-48 text-xs">{r.hold}</span>}</td>
            <td className="pr-2">{v.side} {pct(v.chance)}</td>
            <td className="pr-2">{v.side} {pct(v.market)}</td>
            <td className="pr-2">{c.conflict || m.minute_high_conflict ? '—' : points(v.gap)}</td>
            <td>{signed(weatherValue(c)?.net)}</td>
          </tr>;
        })}</tbody>
      </table></div>
    </details>

    <details>
      <summary className="cursor-pointer text-sm font-bold">How this is calculated</summary>
      <div className="mt-2 space-y-1 text-xs text-slate-400">
        <p>Final high is modeled as the higher of the running station high and the forecast peak still to come. Station readings, forecasts and correction defaults are research inputs; they do not establish a calibrated win probability. Correction inputs: {forecastAdjustmentSummary(m)}. The model allows for observation rounding and assumes possible settlement-source differences. Settlement follows the specific Kalshi contract's official source and rules.</p>
        <p>Cost estimates use a conservative whole-cent fee allowance and a 0.5¢ slippage buffer for one contract. Actual fees, rounding and fills can differ. The shortlist requires a net edge of at least 3¢, a spread at most 3¢ and no position against a 90% favorite.</p>
        {(m.models || []).map((x: any) => <p key={x.id}>{x.label}: {deg(x.max)} (bias {x.bias >= 0 ? '+' : ''}{x.bias.toFixed(1)}° {x.biasSource}, MAE {x.mae.toFixed(1)}°)</p>)}
        <p>Sources: {Object.entries(data.sources ?? {}).map(([k, v]) => `${k.replace(/_/g, ' ')} ${v ? '✓' : '✗'}`).join(' · ')}</p>
        {(m.warnings || []).map((w: string) => <p key={w} className="text-amber-300">{w}</p>)}
        <p>Updated {new Date(data.retrieved).toLocaleTimeString()} · refreshes every 15 seconds; the model is recomputed with the time left on every refresh.</p>
      </div>
    </details>
    <p className="text-xs text-zinc-500">{data.disclaimer}</p>
  </section>;
}
