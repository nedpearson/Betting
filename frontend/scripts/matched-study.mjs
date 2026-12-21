// Offline only. Fix the UTC holdout boundary before observing results.
// node scripts/matched-study.mjs PRIVATE.jsonl YYYY-MM-DD
import {readFile} from 'node:fs/promises'
import {pathToFileURL} from 'node:url'
import {cityForTicker, climateDay} from '../src/weatherOdds.ts'
import {metrics, simulate} from './quant-validation.mjs'

const models = ['minutetemp','astra','hybrid']
const keys = ['market', ...models]
const map = (list, f) => Object.fromEntries(list.map(k=>[k,f(k)]))
const requireValid = (ok, reason) => { if (!ok) throw Error(reason) }
const utc = s => {
  if (typeof s !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(s)) return NaN
  const t = Date.parse(s)
  return Number.isFinite(t) && new Date(t).toISOString().slice(0,19) === s.slice(0,19) ? t : NaN
}
const unit = v => Number.isFinite(v) && v >= 0 && v <= 1
const price = v => unit(v) && v > 0 && v < 1 && Math.round(v*10000)/10000 === v
const ratio = (n,total) => total ? n / total : null

function decision(r) {
  const {ticker, asOf, close, yesBid, yesAsk, quoteAt, reviewedAt, minuteAt, rulesHash} = r
  const at = utc(asOf), city = cityForTicker(ticker)
  const day = city && climateDay(ticker,city)
  requireValid(day && /^KXHIGH[A-Z]+-\d\d[A-Z]{3}\d\d-(?:T-?\d+|B-?\d+\.5)$/.test(ticker) &&
    Number.isFinite(utc(day.date+'T00:00:00Z')) && utc(close) === day.end-60000 && at < utc(close),
    'Unsupported weather contract or close')
  requireValid(!['settledAt','outcome','result','settlement_ts','high'].some(k=>k in r), 'Outcome in decision')
  const quoted = yesBid !== null || yesAsk !== null
  if (quoted) requireValid(price(yesBid) && price(yesAsk) && yesBid < yesAsk &&
    utc(quoteAt) <= at && at-utc(quoteAt) < 5000, 'Invalid or stale paired quote')
  const probs = map(models,k=>r.probs?.[k])
  requireValid(Object.values(probs).every(v=>v === null || unit(v)), 'Expected YES probabilities or null')
  if (probs.minutetemp !== null || probs.hybrid !== null) {
    const source = utc(minuteAt)
    requireValid(day.start <= source && source <= at && at-source < (city.station === 'KNYC' ? 90 : 20)*60000,
      'Invalid MinuteTemp observation time')
  }
  if (probs.astra !== null || probs.hybrid !== null)
    requireValid(utc(reviewedAt) <= at, 'Missing or future Astra review')
  probs.market = quoted ? (Math.round(yesBid*10000)+Math.round(yesAsk*10000))/20000 : null
  // One frozen decision per model using the same offers. Never use results to choose a side.
  const sides = map(models,k=>{
    if (!quoted || probs[k] === null) return null
    const side = probs[k] > yesAsk ? 'yes' : probs[k] < yesBid ? 'no' : null
    const trial = simulate({yesBid,yesAsk,probs,sides:{[k]:side}},k)
    return trial && trial.expected >= 0.03-1e-10 ? side : null
  })
  return {ticker,asOf,close,yesBid,yesAsk,rulesHash,probs,sides}
}

function scores(rows, key) {
  if (!rows.length) return null
  // Keep output aggregate-only. The generic research report also carries row examples.
  const {n,brier,logLoss,brierDelta,logLossDelta,accuracyExcludingTies,calibrationError,exploratory95,paper} =
    metrics(rows,key,false)
  return {n,brier,logLoss,brierDelta,logLossDelta,accuracyExcludingTies,calibrationError,exploratory95,paper}
}

function report(rows, until) {
  const finalized = rows.filter(r=>utc(r.available) < until)
  const quoted = finalized.filter(r=>r.probs.market !== null)
  const matched = quoted.filter(r=>models.every(k=>r.probs[k] !== null))
  const common = map(keys,k=>scores(matched,k))
  const coverage = map(keys,k=>{
    const count = rows.filter(r=>r.probs[k] !== null).length
    return {available:count,missing:rows.length-count,coverage:ratio(count,rows.length)}
  })
  // A missing private source need not obscure comparisons of available public forecasts.
  const paired = map(models,k=>{
    const sample = quoted.filter(r=>r.probs[k] !== null)
    return sample.length === matched.length ? {model:common[k],market:common.market}
      : {model:scores(sample,k),market:scores(sample,'market')}
  })
  return {decisions:rows.length, finalized:finalized.length, unavailableResults:rows.length-finalized.length,
    coverage,marketAllQuoted:scores(quoted,'market'),matched:matched.length,
    matchedDays:new Set(matched.map(r=>r.asOf.slice(0,10))).size,
    matchedCoverage:ratio(matched.length,rows.length),common,paired}
}

export function validateStudy(records, now=Date.now()) {
  const byTicker = new Map(), eventDays = new Map(), winners = new Set()
  let last = -Infinity
  for (const r of records) {
    const time = utc(r.type === 'decision' ? r.asOf : r.recordedAt)
    requireValid(time >= last && time <= now, 'Future or unordered journal record')
    last = time
    const original = byTicker.get(r.ticker)
    if (r.type === 'decision') {
      requireValid(!original,'Duplicate contract decision')
      const row = decision(r)
      const event = r.ticker.split('-').slice(0,2).join('-'), day = row.asOf.slice(0,10)
      requireValid(!eventDays.has(event) || eventDays.get(event) === day,'Split event across decision days')
      eventDays.set(event,day)
      byTicker.set(r.ticker,row)
    } else {
      requireValid(r.type === 'result' && original && !original.available && r.rulesHash === original.rulesHash &&
        utc(r.close) === utc(original.close) && utc(r.close) <= utc(r.settledAt) && utc(r.settledAt) <= time &&
        [0,1].includes(r.outcome),'Invalid, duplicate or unmatched settlement')
      if (r.outcome === 1) {
        const event = r.ticker.split('-').slice(0,2).join('-')
        requireValid(!winners.has(event),'Contradictory bracket outcomes')
        winners.add(event)
      }
      Object.assign(original,{outcome:r.outcome,settledAt:r.settledAt,available:r.recordedAt})
    }
  }
  return [...byTicker.values()]
}

export function matchedStudy(records, holdoutStart, now=Date.now()) {
  const cutoff = utc(holdoutStart+'T00:00:00Z')
  requireValid(Number.isFinite(cutoff) && Number.isFinite(now), 'Expected UTC holdout date YYYY-MM-DD')
  const rows = validateStudy(records,now)
  return {status:'PAPER ONLY',promotionAllowed:false,holdoutStart,
    development:report(rows.filter(r=>utc(r.asOf)<cutoff),cutoff),
    holdout:report(rows.filter(r=>utc(r.asOf)>=cutoff),Infinity),
    notes:[
      'One decision per contract. The pre-cutoff report excludes results received at or after the UTC boundary.',
      'Common scores use the complete four-way intersection. Each paired score uses only its own matched midpoint control. Missing observations may bias both.',
      'Astra reviews the public quantitative forecast. All probabilities are numerical inputs, never inferred from missing reviews.',
      'Loss deltas subtract Kalshi midpoint loss. Negative favors the candidate. Calibration uses ten YES probability bins.',
      'Exploratory 95% paired bounds use 4,000 circular three-day block resamples of whole UTC dates. Requires ten observed days and at least half of calendar days covered.',
      'Paper only at 3¢ estimated net or higher, one contract at ask, 7% quadratic fee rounded up to cents and $0.005 assumed slippage. Drawdown follows reported results. No fills or provenance independently verified.'
    ]}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [file,cutoff] = process.argv.slice(2)
  requireValid(file && cutoff, 'Usage: node scripts/matched-study.mjs PRIVATE.jsonl YYYY-MM-DD')
  const raw = await readFile(file,'utf8')
  requireValid(!raw || raw.endsWith('\n'),'Incomplete journal')
  const records = raw ? raw.trimEnd().split('\n').map((line,i)=>{
    try { return JSON.parse(line) } catch { throw Error('Invalid journal JSON at line '+(i+1)) }
  }) : []
  console.log(JSON.stringify(matchedStudy(records,cutoff),null,2))
}
