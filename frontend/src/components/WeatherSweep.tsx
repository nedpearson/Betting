import {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react'
import {CITIES, climateDay, minuteCities as cities, peakPassed, weatherConflict} from '../weatherOdds'
import {weatherGap, type GapRow} from '../weatherBoard'
import {WeatherGaps} from './WeatherGaps'
import {pct} from '../oddsReasoning'
import {bracketLabels, Coverage, download, studyReason, validStudy, type Study} from './WeatherStudy'

type Result = {study: Study} | {message: string}
export type AstraWeatherReview = {
  ticker: string; station: string; asOf: string; reviewedAt: string; minuteAt: string; quoteAt: string
  yes: number; yesBid: number; yesAsk: number; holdsYes: number; method: 'Multi-model' | 'NWS hybrid'
  summary?: string; challenge?: string
}
type SweepProps = {visible?: boolean; onReviews?: (reviews: Record<string, AstraWeatherReview>) => void}
const timestamp = (s?: string | null) => typeof s === 'string' && /Z$/.test(s) ? Date.parse(s) : NaN

// A snapshot remains exportable after its forecast is too old to headline.
function forecast(study: Study, city: string, now: number): {text: string; outlook?: number[]; gaps?: GapRow[]; reviews?: AstraWeatherReview[]; held?: boolean} {
  const {records, asOf, review, outlook} = study
  const useOutlook = !!outlook && outlook.status !== 'missing_forecast'
  if (study.minuteConflict || outlook?.status === 'conflict') return {text:'High readings disagree'}
  if (useOutlook && (outlook.method !== 'multi-model-v1' || outlook.status !== 'ready' ||
      outlook.review !== 'clear' || !Number.isInteger(outlook.families) || outlook.families < 3 ||
      (outlook.corroboration !== 'NWS' && outlook.corroboration !== 'METAR') ||
      !Number.isInteger(outlook.weighted) || outlook.weighted < 0 || outlook.weighted > outlook.models ||
      !Number.isInteger(outlook.models) || outlook.models < outlook.families ||
      !Array.isArray(outlook.brackets) || outlook.brackets.length !== 6))
    return {text:outlook.review !== 'clear' ? studyReason(outlook.review) : 'Multi-model forecast unavailable'}
  if (review !== 'clear' && !(useOutlook && review === 'public_inputs_missing')) return {text:studyReason(review)}
  const labels = bracketLabels(study)
  const at = timestamp(asOf), day = climateDay(study.event, CITIES[city])
  if (!day || !(day.start <= at && at <= now && now - at < 90000 && now < day.end - 60000))
    return {text:'Snapshot expired'}
  if (!labels) return {text:'Incomplete brackets'}
  const age = (value?: string | null) => at - timestamp(value)
  const probabilities: number[] = []
  for (const row of records) {
    const p = useOutlook ? outlook.brackets.find(b => b?.ticker === row.ticker)?.yes : row.probs.hybrid
    if (typeof p !== 'number' || !(p >= 0 && p <= 1) || row.probs.minutetemp === null ||
        (!useOutlook && row.probs.astra === null)) return {text:'Forecast unavailable'}
    if (useOutlook && (row.outlookReview !== 'clear' || row.outlookStatus !== 'ready' || row.probs.outlook !== p))
      return {text:'Evidence could not be verified'}
    if (row.station !== study.station || row.asOf !== asOf || row.review !== review ||
        timestamp(row.close) !== day.end - 60000 || row.minuteAt !== records[0].minuteAt ||
        row.reviewedAt !== records[0].reviewedAt || !(age(row.reviewedAt) >= 0 && age(row.reviewedAt) < 90000) ||
        !(timestamp(row.minuteAt) >= day.start && age(row.minuteAt) >= 0 && now - timestamp(row.minuteAt) < (city === 'nyc' ? 90 : 20) * 60000) ||
        (row.yesBid !== null && !(age(row.quoteAt) >= 0 && age(row.quoteAt) < 5000)))
      return {text:'Evidence could not be verified'}
    probabilities.push(p)
  }
  if (Math.abs(probabilities.reduce((a,b) => a+b, 0) - 1) > 1e-6) return {text:'Inconsistent probabilities'}
  const best = Math.max(...probabilities)
  const text = probabilities.filter(p => Math.abs(best-p) < 1e-9).length !== 1 ? 'Tied forecast'
    : labels[probabilities.indexOf(best)]+' · '+pct(best)+(useOutlook ? ' multi-model' : ' hybrid')
  const result = {text, outlook:useOutlook ? probabilities : undefined}
  // Each complete, reviewed station is one distribution. Never rescue a
  // sibling contract when a credible quote contradicts that distribution.
  if (Math.abs(records.reduce((sum,r) => sum + r.probs.minutetemp!, 0)-1) > 1e-6 ||
      records.some((r,i) => r.yesBid !== null && r.yesAsk !== null &&
        weatherConflict(probabilities[i],(r.yesBid+r.yesAsk)/2,{peakPassed:peakPassed(day,at)})))
    return {...result, held:true}
  // Share only verified fields with Bet details, before the top-five cutoff.
  // The full private capture stays in this component for owner export.
  const method = useOutlook ? 'Multi-model' : 'NWS hybrid'
  const reviews: AstraWeatherReview[] = []
  const gaps = records.flatMap((r,i): GapRow[] => {
    if (r.yesBid === null || r.yesAsk === null || !r.quoteAt || !r.minuteAt || !r.reviewedAt ||
        now - timestamp(r.quoteAt) >= 90000 || now - timestamp(r.reviewedAt) >= 90000) return []
    reviews.push({ticker:r.ticker,station:study.station,asOf,reviewedAt:r.reviewedAt,minuteAt:r.minuteAt,quoteAt:r.quoteAt,
      yes:probabilities[i],yesBid:r.yesBid,yesAsk:r.yesAsk,holdsYes:r.probs.minutetemp!,method,
      summary:typeof outlook?.summary === 'string' ? outlook.summary.trim() : undefined,
      challenge:typeof outlook?.challenge === 'string' ? outlook.challenge.trim() : undefined})
    const gap = weatherGap(probabilities[i],r.yesBid,r.yesAsk,Number((1-r.yesBid).toFixed(4)))
    return gap ? [{...gap,ticker:r.ticker,label:labels[i],observed:r.minuteAt,quoted:r.quoteAt,
      evidence:{holdsYes:r.probs.minutetemp!,method}}] : []
  })
  return {...result,gaps,reviews}
}

type Session = {controller: AbortController; automatic: boolean; timer?: number}
function stop(session: Session | null) {
  if (!session) return
  window.clearTimeout(session.timer)
  session.controller.abort()
}

export function WeatherSweep({visible = true, onReviews}: SweepProps) {
  const panel = useRef<HTMLDetailsElement>(null)
  const active = useRef<Session | null>(null)
  const [busy, setBusy] = useState(false)
  const [round, setRound] = useState(0)
  const [notice, setNotice] = useState('')
  const [results, setResults] = useState<Record<string, Result>>({})
  const [shareReviews, setShareReviews] = useState(false)
  const published = useRef({results, keys:'', notify:onReviews})

  const cancel = useCallback(() => {
    setShareReviews(false)
    if (active.current?.timer === undefined) setResults({})
    if (active.current?.automatic) setNotice('Auto-review stopped.')
    stop(active.current)
    active.current = null
    setRound(0)
    setBusy(false)
  }, [])
  const stopAuto = useCallback(() => {
    if (active.current?.automatic) cancel()
  }, [cancel])
  useLayoutEffect(() => { if (!visible) stopAuto() }, [visible, stopAuto])
  useLayoutEffect(() => {
    const check = () => { if (document.visibilityState !== 'visible') stopAuto() }
    const reset = () => { cancel(); setResults({}); setNotice('') }
    document.addEventListener('visibilitychange', check)
    window.addEventListener('pagehide', stopAuto)
    window.addEventListener('boi:identity-changed', reset)
    return () => {
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('pagehide', stopAuto)
      window.removeEventListener('boi:identity-changed', reset)
      stop(active.current)
      active.current = null
      if (published.current.keys) published.current.notify?.({})
    }
  }, [stopAuto, cancel])

  function start(automatic: boolean) {
    if (active.current || !visible) return
    const session = {controller: new AbortController(), automatic}
    active.current = session
    setNotice('')
    setShareReviews(true)
    void scan(session, 1)
  }

  async function scan(session: Session, index: number) {
    const {controller, automatic} = session
    const ready = () => {
      if (controller.signal.aborted || active.current !== session) return false
      if (!automatic || (document.visibilityState === 'visible' && panel.current?.open && !panel.current.closest('[hidden]'))) return true
      cancel()
      return false
    }
    if (!ready()) return
    session.timer = undefined
    if (automatic) setRound(index)
    setBusy(true)
    setResults({})
    let next = 0, stopped = false
    const save = (city: string, result: Result) => {
      if (automatic && 'message' in result) stopped = true
      setResults(old => controller.signal.aborted ? old : {...old, [city]: result})
    }
    async function worker() {
      while (!stopped && next < cities.length && ready()) {
        const city = cities[next++]
        try {
          const response = await fetch('/api/markets?'+new URLSearchParams({view:'matched',city,mode:'outlook'}), {
            method:'POST', cache:'no-store', credentials:'same-origin', redirect:'error', signal:controller.signal,
          })
          const data = await response.json().catch(() => null)
          if (controller.signal.aborted) return
          const code = [data?.code, data?.outlook?.review, data?.review].find(value =>
            ['insufficient_quota','rate_limited','unconfigured','permission_denied','model_not_found'].includes(value))
          if ([401,403,429].includes(response.status) || code)
            stopped = true
          // A provider failure may be embedded in an otherwise successful snapshot.
          const review = data?.outlook?.review ?? data?.review
          if (!response.ok || code || (automatic && !['clear','gap','sensitive','conflict','public_inputs_missing','expired'].includes(review)))
            save(city, {message:studyReason(code ?? review, response.status)})
          else if (!validStudy(data, city, CITIES[city].station) || !bracketLabels(data) || data.records.some((r: {version?: string}) => r.version !== 'weather-outlook-v1'))
            save(city, {message:'Snapshot could not be verified'})
          else save(city, {study:data})
        } catch {
          if (!controller.signal.aborted) save(city, {message:'Weather comparison unavailable'})
        }
      }
    }
    await Promise.all([worker(), worker()])
    if (!ready()) return
    for (const city of cities.slice(next)) save(city, {message:automatic ? 'Skipped after review error' : 'Skipped after review limit or access error'})
    setBusy(false)
    if (automatic && !stopped && index < 3) {
      session.timer = window.setTimeout(() => void scan(session, index + 1), 90000)
      return
    }
    active.current = null
    setRound(0)
    if (automatic) setNotice(stopped ? 'Auto-review stopped after an error.' : 'Auto-review complete · 3 scans')
  }

  const studies = Object.values(results).flatMap(r => 'study' in r ? [r.study] : [])
  const [, tick] = useState(0)
  useEffect(() => {
    if (!studies.length) return
    const timer = window.setInterval(() => tick(n => n+1), 1000)
    return () => window.clearInterval(timer)
  }, [studies.length])
  const now = Date.now()
  const forecasts = new Map(cities.map(city => {
    const result = results[city]
    return [city, result && 'study' in result ? forecast(result.study, city, now) : null]
  }))
  const gaps = cities.flatMap(city => forecasts.get(city)?.gaps ?? [])
  useLayoutEffect(() => {
    // A fixed scan only changes when a response arrives or a ticker expires.
    // Avoid re-rendering the entire market board on each one-second clock tick.
    const rows = visible && shareReviews && onReviews ? cities.flatMap(city => forecasts.get(city)?.reviews ?? []) : []
    const keys = rows.map(r => r.ticker).join(',')
    const previous = published.current
    published.current = {results, keys, notify:onReviews}
    if (previous.keys !== keys || (keys && previous.results !== results))
      onReviews?.(Object.fromEntries(rows.map(row => [row.ticker, row])))
  })
  return <details ref={panel} onToggle={event => { if (!event.currentTarget.open) stopAuto() }}
    className="rounded-2xl border border-slate-800 bg-slate-900/40 px-4 text-sm text-slate-300 [overflow-wrap:anywhere]">
    <summary className="min-h-11 cursor-pointer py-3 font-bold text-cyan-200">Daily high forecasts · Four cities</summary>
    <div className="space-y-3 pb-4">
      <p>Most likely daily high by city. MinuteTemp’s high is combined with an Astra-reviewed Open-Meteo forecast or, when unavailable, the NWS hybrid. Fixed snapshots for research only.</p>
      <p className="text-xs text-slate-400">Up to four paid Astra API requests per scan. Astra receives only public inputs. Canceling cannot undo requests already sent. Export before rescanning.</p>
      <p className="text-xs text-slate-300">Auto-review runs 3 scans with a 90-second wait after each completed scan, up to 12 paid Astra requests. Only the latest scan is kept. Closing this panel or hiding the view stops auto-review.</p>
      <div className="flex flex-wrap items-center gap-2">
        {busy || round > 0
          ? <button type="button" onClick={cancel} className="min-h-11 rounded-xl border border-slate-600 px-3">{round ? 'Stop auto-review' : 'Cancel scan'}</button>
          : <>
            <button type="button" onClick={() => start(false)} className="min-h-11 rounded-xl border border-cyan-500/30 bg-cyan-500/10 px-3 font-semibold text-cyan-200">Scan four cities with Astra</button>
            <button type="button" onClick={() => start(true)} className="min-h-11 rounded-xl border border-slate-600 px-3 font-semibold text-white">Start auto-review</button>
          </>}
        {round > 0 && <span role="status" className="text-xs text-cyan-200">Auto-review · {round} of 3 {busy ? 'in progress' : 'complete · Waiting 90 seconds'}</span>}
        {notice && <span role="status" className="text-xs text-slate-300">{notice}</span>}
      </div>
      {(busy || Object.keys(results).length > 0) && <>
        <p role="status" className="text-xs">{busy ? 'Scanning' : 'Finished'} · {studies.length} of 4 snapshots</p>
        <WeatherGaps rows={gaps}/>
        {!busy && !gaps.length && <p className="text-sky-200">No qualifying Astra-reviewed gap. Check the station results and prices below.</p>}
        {!busy && studies.length > 0 && <button type="button" className="min-h-11 rounded-xl border border-slate-700 px-3" onClick={()=>download(studies)}>Export all stations · Private JSONL</button>}
        {cities.map(city => {
          const result = results[city], name = CITIES[city].name
          if (!result || 'message' in result) return <p key={city} className="text-sm text-slate-400">{name} · {result && 'message' in result ? result.message : 'Pending'}</p>
          const {study} = result
          const prediction = forecasts.get(city)!
          return <details key={city} className="rounded-xl border border-slate-800 px-3">
            <summary className="min-h-11 cursor-pointer py-3">
              <strong className="text-white">{name}</strong> · {prediction.text}
              {prediction.held && <span className="ml-2 text-amber-200">Gaps held for conflicting data</span>}
              <time className="ml-2 text-xs text-slate-400" dateTime={study.asOf}>{new Date(study.asOf).toLocaleTimeString()}</time>
            </summary>
            <div className="space-y-3 pb-3"><Coverage study={study} outlook={prediction.outlook}/></div>
          </details>
        })}
      </>}
    </div>
  </details>
}
