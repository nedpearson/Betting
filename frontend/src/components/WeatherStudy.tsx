import {useEffect, useRef, useState} from 'react'
import {pct} from '../oddsReasoning'
import {weatherCityForTicker} from '../researchContext'

const models = ['minutetemp', 'astra', 'hybrid'] as const
type Decision = {
  type: 'decision'
  ticker: string
  version?: string
  outlookReview?: string
  outlookStatus?: string
  station?: string
  review?: string
  asOf?: string
  close?: string
  minuteAt?: string | null
  reviewedAt?: string | null
  quoteAt?: string | null
  probs: Record<typeof models[number], number | null> & {outlook?: number | null}
  yesBid: number | null
  yesAsk: number | null
}
type Outlook = {
  method: string; review: string; models: number; families: number; weighted: number; status: string
  brackets: {ticker: string; yes: number}[]; corroboration?: string | null
  summary?: string | null; challenge?: string | null
}
export type Study = {outlook?: Outlook, minuteConflict?: boolean, event: string, station: string, review: string, asOf: string, records: Decision[]}
const unit = (n: unknown): n is number => typeof n === 'number' && n >= 0 && n <= 1

export function validStudy(data: Study, city: string, station: string) {
  if (!data || data.station !== station || weatherCityForTicker(data.event) !== city ||
      !/^KXHIGH[A-Z]+-\d\d[A-Z]{3}\d\d$/.test(data.event) ||
      typeof data.asOf !== 'string' || !data.asOf.endsWith('Z') || !Number.isFinite(Date.parse(data.asOf)) ||
      typeof data.review !== 'string' || !data.review.trim() || !Array.isArray(data.records)) return false
  const seen = new Set<string>()
  return data.records.every(row => {
    if (row?.type !== 'decision' || typeof row.ticker !== 'string' || !row.ticker.startsWith(data.event+'-') ||
        !/^(?:T-?\d+|B-?\d+\.5)$/.test(row.ticker.slice(data.event.length+1)) ||
        seen.has(row.ticker) || (row.station !== undefined && row.station !== station) ||
        (row.asOf !== undefined && row.asOf !== data.asOf) || (row.review !== undefined && row.review !== data.review) ||
        !models.every(key => row.probs?.[key] === null || unit(row.probs?.[key])) ||
        (data.review !== 'clear' && (row.probs.astra !== null || row.probs.hybrid !== null)) ||
        (data.minuteConflict && (row.probs.minutetemp !== null || row.probs.hybrid !== null))) return false
    seen.add(row.ticker)
    return (row.yesBid === null && row.yesAsk === null) || (unit(row.yesBid) && unit(row.yesAsk) &&
      row.yesBid > 0 && row.yesAsk < 1 && row.yesBid < row.yesAsk)
  })
}

export function studyReason(code: string, status = 200) {
  if (code === 'insufficient_quota') return 'Astra API quota unavailable. Check project billing.'
  if (code === 'rate_limited' || status === 429) return 'Review limit reached. Try again later.'
  if (code === 'model_not_found' || code === 'permission_denied') return 'This project cannot access Astra.'
  if (code === 'unconfigured') return 'Astra is not configured.'
  if (status === 401 || status === 403) return 'Sign in as the owner to compare forecasts.'
  if (status === 200 && ['public_inputs_missing','expired','conflict','gap','sensitive','unavailable'].includes(code))
    return code.replaceAll('_', ' ')
  return 'Weather comparison unavailable. Try again later.'
}

export function download(input: Study | Study[]) {
  const group = Array.isArray(input)
  const studies = group ? [...input].sort((a,b)=>Date.parse(a.asOf)-Date.parse(b.asOf)) : [input]
  const study = studies[0]
  if (!study) return
  const outlook = study.records[0]?.version === 'weather-outlook-v1'
  const records = studies.flatMap(s=>s.records)
  if ((group || outlook) && records.some(r=>r.version !== 'weather-outlook-v1')) return
  const lines = records.map(row => JSON.stringify(row)+'\n')
  const url = URL.createObjectURL(new Blob(lines, {type:'application/x-ndjson'}))
  const link = document.createElement('a')
  link.href = url
  link.download = 'private-'+(outlook ? 'outlook-' : '')+(group ? 'cities' : study.station)+'-'+new Date(study.asOf).toISOString().replaceAll(':','-')+'.jsonl'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

// A T ticker alone doesn't specify which tail wins. Decode the tails only
// when the complete sorted six-bracket ladder matches the capture format.
export function bracketLabels({event, records}: Study) {
  const ids = records.map(row => row.ticker.slice(event.length + 1))
  const low = Number(ids[0]?.slice(1))
  const full = Number.isSafeInteger(low) && ids.length === 6 && ids[0] === 'T'+low && ids[5] === 'T'+(low+7)
    && ids.slice(1,5).every((id,i) => id === 'B'+(low + i*2 + 0.5))
  if (!full) return null
  return ids.map((_,i) => i === 0 ? '<'+low+'°F' : i === 5 ? '>'+(low+7)+'°F'
    : (low + i*2 - 2)+'–'+(low + i*2 - 1)+'°F')
}

const difference = new Intl.NumberFormat('en-US', {maximumFractionDigits: 1, signDisplay: 'exceptZero'})

function BracketTable({study, outlook}: {study: Study; outlook?: number[]}) {
  const columns = outlook ? ['outlook' as const, ...models] : models
  const labels = bracketLabels(study) ?? study.records.map(row => row.ticker.slice(study.event.length + 1))
  return <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-900/60 p-2 sm:p-3">
    <table className="w-full table-fixed text-right text-xs tabular-nums sm:text-sm">
      <caption className="pb-2 text-left font-semibold text-slate-100">Daily high · YES by bracket</caption>
      <thead className="text-[11px] leading-tight text-slate-300 sm:text-xs">
        <tr>
          <th scope="col" className="pb-2 text-left">High</th>
          {outlook && <th scope="col" className="pb-2">Multi-<wbr/>model</th>}
          <th scope="col" className="pb-2">Minute<wbr/>Temp</th>
          <th scope="col" className="pb-2">NWS<br/>Astra review</th>
          <th scope="col" className="pb-2">Hybrid</th>
          <th scope="col" className="pb-2">Kalshi<br/>midpoint</th>
        </tr>
      </thead>
      <tbody>{study.records.map((row, i) => {
        const mid = row.yesBid === null || row.yesAsk === null ? null
          : (Math.round(row.yesBid * 10000) + Math.round(row.yesAsk * 10000)) / 20000
        return <tr key={row.ticker} className="border-t border-slate-800 align-top">
          <th scope="row" className="py-2 text-left font-medium text-slate-100">
            {labels[i]}<span className="hidden text-xs font-normal text-slate-400 sm:block">{row.ticker}</span>
          </th>
          {columns.map(key => {
            const value = key === 'outlook' ? outlook![i] : row.probs[key]
            return <td key={key} className={key === 'outlook' ? 'py-2 font-semibold text-sky-200' : 'py-2 text-slate-100'}>
              {pct(value)}
              {value !== null && mid !== null && <span className="block text-[11px] text-slate-400 sm:text-xs">
                {difference.format((value - mid) * 100)}
              </span>}
            </td>
          })}
          <td className="py-2 font-semibold text-cyan-200">{pct(mid)}</td>
        </tr>
      })}</tbody>
    </table>
    <p className="text-xs text-slate-400">Small numbers show percentage points above (+) or below (−) the Kalshi YES bid–ask midpoint. A dash means unavailable. Differences alone cannot establish accuracy or profit.</p>
  </div>
}

export function Coverage({study, outlook}: {study: Study; outlook?: number[]}) {
  const {records, review, asOf} = study
  const paired = records.filter(row => row.yesBid !== null).length
  const notes = study.outlook?.method === 'multi-model-v1' ? study.outlook : null
  const complete = records.filter(r => r.yesBid !== null && models.every(k => r.probs[k] !== null)).length
  const missing = ['MinuteTemp', 'Astra-reviewed NWS', 'Hybrid', 'Kalshi midpoint'].map((label, i) => {
    const count = records.filter(r => i === models.length ? r.yesBid === null : r.probs[models[i]] === null).length
    return count ? label+' ('+count+')' : ''
  }).filter(Boolean)
  return <>
    <div role="status" className="space-y-1 text-sm">
      <p className="text-xs text-slate-400">{study.station} · {study.event} · Fixed snapshot at <time dateTime={asOf}>{new Date(asOf).toLocaleString('en-US', {timeZoneName:'short'})}</time>. Run again to refresh.</p>
      {study.minuteConflict && <p className="text-amber-200">The rounded MinuteTemp high differs from the latest station report. MinuteTemp and hybrid comparisons are withheld for this snapshot.</p>}
      {outlook && study.outlook && <p>Multi-model · Astra review clear · {study.outlook.models} models in {study.outlook.families} families.
        {' '}{study.outlook.weighted} weighted using MinuteTemp error history.
        {study.outlook.corroboration === 'NWS' || study.outlook.corroboration === 'METAR' ? ' High checked against '+study.outlook.corroboration+'.' : ''}
        {' '}Hourly samples can miss peaks. Model issue times are unknown.</p>}
      {typeof notes?.summary === 'string' && notes.summary.trim() && <p><strong>Astra public review</strong> · {notes.summary}</p>}
      {typeof notes?.challenge === 'string' && notes.challenge.trim() && <p><strong>Astra caution</strong> · {notes.challenge}</p>}
      {outlook && <p className="font-semibold text-sky-200">Multi-model · {paired} of {records.length} brackets paired with quotes</p>}
      <p>{study.outlook ? 'NWS' : 'Public'} Astra review · {review === 'clear' ? 'Clear' : studyReason(review)}</p>
      <p className="font-semibold text-cyan-200">{study.outlook && 'NWS comparison · '}{records.length} attempted · {complete} complete {complete === 1 ? 'pair' : 'pairs'}</p>
      <p>Missing inputs · {missing.join(', ') || (records.length ? 'None' : 'No eligible contracts')}</p>
    </div>
    {!!records.length && <BracketTable study={study} outlook={outlook}/>}
    {!!records.length && <button type="button" onClick={() => download(study)}
      className="min-h-11 rounded-xl border border-slate-700 px-3 py-2 font-semibold text-slate-100">Export private JSONL</button>}
  </>
}

// Mounted only by the active owner's personal feed. Changing stations or
// disconnecting unmounts the study and discards the private snapshot.
export function WeatherStudy({city, station}: {city: string, station: string}) {
  const request = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [study, setStudy] = useState<Study | null>(null)
  useEffect(() => () => request.current?.abort(), [])

  async function run() {
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    setStudy(null)
    setError('')
    try {
      const response = await fetch('/api/markets?'+new URLSearchParams({view:'matched',city}), {
        method:'POST', cache:'no-store', credentials:'same-origin', redirect:'error', signal:controller.signal,
      })
      const data = await response.json().catch(() => null)
      if (controller.signal.aborted) return
      if (!response.ok) setError(studyReason(data?.code, response.status))
      else if (!validStudy(data, city, station)) setError('Weather snapshot could not be verified. Export withheld.')
      else setStudy(data)
    } catch {
      if (!controller.signal.aborted) setError('Weather comparison unavailable. Try again later.')
    } finally {
      request.current = null
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  return <details className="border-t border-slate-800 pt-3 [overflow-wrap:anywhere]">
    <summary className="min-h-11 cursor-pointer font-bold text-cyan-200">Compare weather forecasts · Paper only</summary>
    <div className="space-y-3 text-sm leading-relaxed text-slate-300">
      <p>MinuteTemp shows what happens if the high so far holds, allowing for rounding. NWS uses public observations
        and forecasts after Astra checks the inputs. The hybrid uses the MinuteTemp high with that forecast
        only when the observed ranges overlap.</p>
      <p className="text-xs text-slate-400">Each run requests one Astra review when public inputs are available.
        API charges may apply. Astra receives only public data. Export before running again or leaving this city.</p>
      <button type="button" disabled={busy} onClick={run}
        className="min-h-11 rounded-xl border border-cyan-500/30 bg-cyan-500/10 px-3 py-2 font-semibold text-cyan-200 disabled:opacity-50">
        {busy ? 'Comparing…' : 'Compare with Astra'}
      </button>
      {error && <p role="alert" className="text-amber-200">{error}</p>}
      {study && <Coverage study={study}/>}
    </div>
  </details>
}
