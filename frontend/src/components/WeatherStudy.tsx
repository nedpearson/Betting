import {useEffect, useRef, useState} from 'react'
import {weatherCityForTicker} from '../researchContext'

const models = ['minutetemp', 'astra', 'hybrid'] as const
type Decision = {
  type: 'decision'
  ticker: string
  station?: string
  review?: string
  asOf?: string
  probs: Record<typeof models[number], number | null>
  yesBid: number | null
  yesAsk: number | null
}
type Study = {event: string, station: string, review: string, asOf: string, records: Decision[]}
const unit = (n: unknown): n is number => typeof n === 'number' && n >= 0 && n <= 1

function valid(data: Study, city: string, station: string) {
  if (!data || data.station !== station || weatherCityForTicker(data.event) !== city ||
      typeof data.asOf !== 'string' || !data.asOf.endsWith('Z') || !Number.isFinite(Date.parse(data.asOf)) ||
      typeof data.review !== 'string' || !data.review.trim() || !Array.isArray(data.records)) return false
  const seen = new Set<string>()
  return data.records.every(row => {
    if (row?.type !== 'decision' || typeof row.ticker !== 'string' || !row.ticker.startsWith(data.event+'-') ||
        seen.has(row.ticker) || (row.station !== undefined && row.station !== station) ||
        (row.asOf !== undefined && row.asOf !== data.asOf) || (row.review !== undefined && row.review !== data.review) ||
        !models.every(key => row.probs?.[key] === null || unit(row.probs?.[key])) ||
        (data.review !== 'clear' && (row.probs.astra !== null || row.probs.hybrid !== null))) return false
    seen.add(row.ticker)
    return (row.yesBid === null && row.yesAsk === null) || (unit(row.yesBid) && unit(row.yesAsk) &&
      row.yesBid > 0 && row.yesAsk < 1 && row.yesBid < row.yesAsk)
  })
}

function reason(code: string, status = 200) {
  if (code === 'insufficient_quota') return 'Astra API quota unavailable. Check project billing.'
  if (code === 'rate_limited' || status === 429) return 'Review limit reached. Try again later.'
  if (code === 'model_not_found' || code === 'permission_denied') return 'This project cannot access Astra.'
  if (code === 'unconfigured') return 'Astra is not configured.'
  if (status === 401 || status === 403) return 'Sign in as the owner to compare forecasts.'
  return status === 200 ? code.replaceAll('_', ' ') : 'Weather comparison unavailable. Try again later.'
}

function download(study: Study) {
  const lines = study.records.map(row => JSON.stringify(row)+'\n')
  const url = URL.createObjectURL(new Blob(lines, {type:'application/x-ndjson'}))
  const link = document.createElement('a')
  link.href = url
  link.download = 'private-'+study.station+'-'+new Date(study.asOf).toISOString().replaceAll(':','-')+'.jsonl'
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function Coverage({study}: {study: Study}) {
  const {records, review, asOf} = study
  const complete = records.filter(r => r.yesBid !== null && models.every(k => r.probs[k] !== null)).length
  const missing = ['MinuteTemp', 'Astra-reviewed NWS', 'Hybrid', 'Kalshi midpoint'].map((label, i) => {
    const count = records.filter(r => i === models.length ? r.yesBid === null : r.probs[models[i]] === null).length
    return count ? label+' ('+count+')' : ''
  }).filter(Boolean)
  return <>
    <div role="status" className="space-y-1 text-sm">
      <p className="text-xs text-slate-400">{study.station} · <time dateTime={asOf}>{new Date(asOf).toLocaleString()}</time></p>
      <p>Public Astra review · {review === 'clear' ? 'Clear' : reason(review)}</p>
      <p className="font-semibold text-cyan-200">{records.length} attempted · {complete} complete {complete === 1 ? 'pair' : 'pairs'}</p>
      <p>Missing inputs · {missing.join(', ') || (records.length ? 'None' : 'No eligible contracts')}</p>
    </div>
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
      if (!response.ok) setError(reason(data?.code, response.status))
      else if (!valid(data, city, station)) setError('Weather snapshot could not be verified. Export withheld.')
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
      <p>Compare three estimates against the same Kalshi midpoint. Our baseline assumes the high measured by
        MinuteTemp stays unchanged. The second estimate uses a fixed calculation on NWS guidance reviewed by Astra.
        The hybrid combines that guidance with the measured high.</p>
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
