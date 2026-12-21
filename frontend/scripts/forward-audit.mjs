// Offline, read-only. Node 24: node scripts/forward-audit.mjs /path/to/forward/records.jsonl
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { loadJournal } from './forward-test.mjs'
import { slots } from './forward-journal.mjs'
import { winnerSide, winnerStart } from './winner-paper.mjs'
import { compare } from './model-backtest.mjs'
import { checkWeather, metrics, simulate } from './quant-validation.mjs'

const map = (keys, f) => Object.fromEntries(keys.map(k => [k, f(k)]))
const hash = s => createHash('sha256').update(s).digest('hex')
const groups = f => map(['combined','btc','weather'], k => f(r => k === 'combined' || r.domain === k))
const keys = ['market','prior','raw','winner']

function digest(rows, forward) {
  const dates = [...new Set(rows.map(r => r.asOf.slice(0,10)))].sort()
  const models = rows.length ? map(keys, key => {
    const { brier, logLoss, brierDelta, logLossDelta, exploratory95, paper, displayedDepthSubset } =
      metrics(rows, key, forward)
    const trades = rows.filter(r => r.sides[key])
    const wins = trades.filter(r => simulate(r,key).win).length
    return { brier, logLoss, brierDelta, logLossDelta, exploratory95,
      paper: paper && { ...paper, wins,
        observed: forward ? trades.filter(r => r.depth != null).length : null,
        supported: displayedDepthSubset?.trades ?? null,
        supportedNetUsd: displayedDepthSubset?.netUsd ?? null } }
  }) : null
  return { settled: rows.length, days: dates.length, firstDay: dates[0] ?? null, lastDay: dates.at(-1) ?? null, models }
}

async function history() {
  const names = ['model-inputs','settled','holdout']
  const files = await Promise.all(names.map(name =>
    readFile(new URL('./sample/'+name+'.json',import.meta.url),'utf8')))
  const [inputs,original,held] = files.map(JSON.parse)
  inputs.weather.forEach(checkWeather)
  const replay = compare(inputs,[...original,...held])
  const rows = [...replay.rows,...replay.weekRows].map(r => {
    const probs = {...r.predictions, winner:r.predictions.rolling ?? r.predictions.prior}
    const sides = map(Object.keys(r.picks), k => r.picks[k].side)
    sides.winner = winnerSide({...r, probs, sides})
    return {...r, available:r.settledAt, probs, sides}
  })
  return { inputs:map(names, k => hash(files[names.indexOf(k)])),
    excludedBtc: inputs.btc.length + inputs.week.length - rows.filter(r=>r.domain==='btc').length,
    ...groups(include => digest(rows.filter(include), false)) }
}

export async function forwardAudit(raw) {
  const j = loadJournal(raw, Date.now())
  const last = j.records.at(-1)
  const asOf = Date.parse(last.recordedAt)
  const rows = []
  const eventIds = new Set()
  for (const slot of slots) {
    const lock = j.entries.get(slot.id)
    if (lock?.type !== 'forecast') continue
    const event = lock.ticker.split('-').slice(0,2).join('-')
    if (eventIds.has(event)) throw Error('Duplicate forecast event '+event)
    eventIds.add(event)
  }
  for (const record of j.records) {
    if (record.type !== 'result') continue
    const lock = j.entries.get(record.id)
    if (Date.parse(lock.row.asOf) < winnerStart) continue
    const domain = record.id.startsWith('btc/') ? 'btc' : 'weather'
    if (domain === 'weather') checkWeather({...lock.row,...record.label})
    rows.push({domain, ticker:lock.ticker, asOf:lock.row.asOf, available:record.recordedAt,
      outcome:record.label.outcome, probs:lock.probs, sides:lock.sides,
      yesAsk:lock.yesAsk, yesBid:lock.yesBid, depth:lock.depth})
  }
  function coverage(planned) {
    const entries = planned.map(s => j.entries.get(s.id)).filter(Boolean)
    const recorded = entries.filter(r => r.type==='forecast').length
    const settled = entries.filter(r => j.labels.has(r.id)).length
    return { recorded, settled, pending:recorded-settled, missed:entries.length-recorded,
      missingPastDeadline:planned.filter(s => s.deadline<=asOf && !j.entries.has(s.id)).length }
  }
  return { version:1, status:'RESEARCH ONLY', promotionAllowed:false,
    journal:{sha256:hash(raw),head:last.digest,records:j.records.length,lastRecordedAt:last.recordedAt},
    all:groups(include => coverage(slots.filter(include))),
    forward:{ start:new Date(winnerStart).toISOString(), ...groups(include => ({
      ...coverage(slots.filter(s => s.at>=winnerStart && include(s))), ...digest(rows.filter(include),true)
    })) },
    historical:await history(),
    notes:[
      'All counts include pre-launch forecasts. Forward compares only forecasts from Winner launch. Pending and missed slots receive no score.',
      'Prior means Current, raw means Revised, winner means Winner + value. The midpoint is a forecast benchmark. Negative loss deltas favor the model.',
      'Paper results use one contract at the side offer, a 7% quadratic fee rounded up to cents and $0.005 slippage. Supported means a later displayed book could cover one at that price. No actual fills verified.',
      'Exploratory 95% intervals use 4,000 paired three-day calendar block draws. Net per settled event counts skips as zero. Insufficient coverage or fewer than ten observed dates gives null.',
      'History pools retrospective samples, including those used to select the rule. The journal chain verifies internal consistency only. Independently check the source, latest head and publication time.'
    ] }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length!==3) throw Error('Usage: node scripts/forward-audit.mjs /path/to/forward/records.jsonl')
  console.log(JSON.stringify(await forwardAudit(await readFile(process.argv[2],'utf8')),null,2))
}
