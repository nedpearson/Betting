// Offline only. No account, order path, API calls or model promotion.
// Run with Node 24 from frontend. Optional --journal FILE --output FILE.
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { compare } from './model-backtest.mjs'
import { Journal, slots } from './forward-journal.mjs'
import { winnerSide, winnerStart } from './winner-paper.mjs'
import { supportedFill } from './forward-depth.mjs'

const firstLock = 'bbc3e85d9a27e25d1e8f149263f9702ed749674385ebd9e2df5bfed06d73ea72'
const keys = ['market','prior','raw','winner','blend','priorBlend']
const sources = ['gfs_global','ecmwf_ifs025','icon_global']
const sha = raw => createHash('sha256').update(raw).digest('hex')
const round = x => Number(x.toFixed(8))
const requireThat = (valid, message) => { if (!valid) throw Error(message) }
const sum = (a, f) => a.reduce((s,r) => s + f(r), 0)
const avg = (a,f) => a.length ? round(sum(a,f) / a.length) : null
const map = (keys,f) => Object.fromEntries(keys.map(k => [k, f(k)]))
const day = r => r.asOf.slice(0,10)
const grouped = (rows,f,g) => {
  const groups = Object.groupBy(rows,f)
  return map(Object.keys(groups).sort(), k => g(groups[k]))
}
const dateOf = s => typeof s === 'string' && s.endsWith('Z') ? Date.parse(s) : NaN
const probability = p => Number.isFinite(p) && p >= 0 && p <= 1
const loss = (p,y) => -Math.log(Math.max(1e-12, y ? p : 1-p))
const brier = (p,y) => (p-y)**2

// Explicitly cross-check historical labels against the range. The journal
// already checks labels but also needs a range-to-ticker check.
export function checkWeather(row) {
  const { strike, models, priorModels } = row.features
  for (const run of [models, priorModels]) {
    requireThat(run.length === sources.length && sources.every(id =>
      run.some(m => m.id === id && Number.isFinite(m.max))), 'Bad weather sources')
  }
  const {strike_type:type, floor_strike:lo, cap_strike:hi} = strike
  const {ticker, high, outcome} = row
  const valid = type === 'between' ? Number.isInteger(lo) && hi === lo + 1 && ticker.endsWith('-B'+(lo+0.5))
    : type === 'greater' ? Number.isInteger(lo) && hi === null && ticker.endsWith('-T'+lo)
    : type === 'less' && Number.isInteger(hi) && lo === null && ticker.endsWith('-T'+hi)
  requireThat(valid, 'Weather strike mismatch '+ticker)
  const yes = type === 'greater' ? high > lo : type === 'less' ? high < hi : high >= lo && high <= hi
  requireThat(Number.isInteger(high) && Number(yes) === outcome, 'Weather settlement mismatch '+ticker)
}

function normalize(r, weather, lock, result) {
  const probs = {...(r.predictions ?? r.probs)}
  const sides = r.picks ? map(Object.keys(r.picks), k => r.picks[k].side) : r.sides
  const {yesBid,yesAsk,ticker,asOf,close,settledAt,outcome,domain,depth} = r
  if (!lock) {
    probs.winner = domain === 'weather' ? probs.rolling : probs.prior
    sides.winner = winnerSide({probs,sides,yesBid,yesAsk})
  }
  requireThat(domain === 'btc' || domain === 'weather', 'Unsupported domain')
  if (domain === 'weather') checkWeather(weather)
  requireThat(dateOf(asOf) < dateOf(close) && dateOf(close) <= dateOf(settledAt) &&
    dateOf(settledAt) <= Date.now() && [0,1].includes(outcome), 'Unresolved or misordered '+ticker)
  requireThat(probability(yesAsk) && probability(yesBid) && 0 < yesBid && yesBid < yesAsk && yesAsk < 1 &&
    probs.market === (yesBid+yesAsk)/2, 'Bad market midpoint '+ticker)
  requireThat(keys.every(k => probability(probs[k]) &&
    (k === 'market' || [null,'yes','no'].includes(sides[k]))), 'Incomplete model comparison '+ticker)
  return {ticker,asOf,close,settledAt,outcome,probs,sides,yesBid,yesAsk,domain,depth,weather,
    available: result?.recordedAt ?? settledAt, lockedAt: lock?.recordedAt ?? null,
    digest: lock?.digest ?? null}
}

// Recompute one contract independently in integer 1/10,000 USD ticks.
// Never infer execution from a price. Half a cent is a sensitivity assumption.
export function simulate(r,k) {
  const side = r.sides[k]
  if (!side) return null
  const yes = side === 'yes'
  const offer = yes ? r.yesAsk : r.yesBid
  requireThat(offer === Math.round(offer*10000)/10000, 'Unsupported quote precision')
  const ticks = (yes ? Math.round(offer*10000) : 10000-Math.round(offer*10000))
  const price = ticks/10000
  const fee = Math.ceil(7*ticks*(10000-ticks)/100000000)/100
  const cost = price + fee + 0.005
  const win = yes ? r.outcome : 1-r.outcome
  return {side,price,fee,cost,win,net:round(win-cost),expected:(yes ? r.probs[k] : 1-r.probs[k])-cost,
    supported:supportedFill(r.depth,side,price),available:r.available}
}

export function economics(trades) {
  if (!trades.length) return {trades:0,netUsd:null,returnOnCost:null,winRate:null,profitFactor:null,
    drawdownUsd:null,expectedNetUsd:null,feesUsd:null,costUsd:null,netBeforeSlippageUsd:null}
  const cost = sum(trades,t=>t.cost), net = sum(trades,t=>t.net)
  const losses = sum(trades,t=>Math.max(-t.net,0))
  let equity = 0, peak = 0, drawdown = 0
  // Simultaneous reports are one observation, independent of row ordering.
  const byTime = grouped(trades,t=>new Date(t.available).toISOString(),ts=>sum(ts,t=>t.net))
  for (const change of Object.values(byTime)) {
    equity += change
    peak = Math.max(peak,equity)
    drawdown = Math.max(drawdown,peak-equity)
  }
  return {trades:trades.length,costUsd:round(cost),feesUsd:round(sum(trades,t=>t.fee)),
    netBeforeSlippageUsd:round(net+trades.length*0.005),netUsd:round(net),
    expectedNetUsd:round(sum(trades,t=>t.expected)),returnOnCost:round(net/cost),
    drawdownUsd:round(drawdown),winRate:avg(trades,t=>t.win),
    profitFactor:losses ? round(sum(trades,t=>Math.max(t.net,0))/losses) : null}
}

// Paired circular moving-block bootstrap. Resample whole decision dates jointly
// across cities and intraday BTC observations. Never resample individual bets.
function intervals(rows, k) {
  const days = grouped(rows,day,rs=>[rs.length,
    sum(rs,r=>brier(r.probs[k],r.outcome)-brier(r.probs.market,r.outcome)),
    sum(rs,r=>loss(r.probs[k],r.outcome)-loss(r.probs.market,r.outcome)),
    sum(rs,r=>simulate(r,k)?.net ?? 0)])
  const dates = Object.keys(days)
  if (dates.length < 10) return null
  const first = Date.parse(dates[0]), n = 1+(Date.parse(dates.at(-1))-first)/86400000
  if (n > dates.length*2) return null
  // Leave gaps in calendar time. Missing dates contribute neither events nor outcomes.
  const blocks = Array.from({length:n},(_,i)=>days[new Date(first+i*86400000).toISOString().slice(0,10)] ?? [0,0,0,0])
  let seed = 20261219
  const draws = [[],[],[]]
  for (let j=0;j<4000;j++) {
    const totals = [0,0,0,0]
    for (let i=0;i<n;i+=3) {
      seed = (Math.imul(1664525,seed)+1013904223) >>> 0
      const start = Math.floor(seed*n/4294967296)
      for (let d=0;d<3 && i+d<n;d++) {
        const sample = blocks[(start+d)%n]
        for (let c=0;c<4;c++) totals[c] += sample[c]
      }
    }
    if (!totals[0]) return null
    for (let c=0;c<3;c++) draws[c].push(totals[c+1]/totals[0])
  }
  const bounds = a => {
    a.sort((x,y)=>x-y)
    return [round(a[99]),round(a[3899])]
  }
  return {brierDelta:bounds(draws[0]),logLossDelta:bounds(draws[1]),
    paperNetUsdPerEvent:rows.some(r=>r.sides[k]) ? bounds(draws[2]) : null}
}

function errors(rows,k) {
  return {n:rows.length,brier:avg(rows,r=>brier(r.probs[k],r.outcome)),
    logLoss:avg(rows,r=>loss(r.probs[k],r.outcome)),
    brierDelta:avg(rows,r=>brier(r.probs[k],r.outcome)-brier(r.probs.market,r.outcome)),
    logLossDelta:avg(rows,r=>loss(r.probs[k],r.outcome)-loss(r.probs.market,r.outcome)),
    predictedYes:avg(rows,r=>r.probs[k]),observedYes:avg(rows,r=>r.outcome)}
}

export function metrics(rows,k,forward) {
  const bins = grouped(rows,r=>Math.min(9,Math.floor(10*r.probs[k])),rs=>errors(rs,k))
  const trades = k === 'market' ? [] : rows.map(r=>simulate(r,k)).filter(Boolean)
  return {...errors(rows,k),ties:rows.filter(r=>r.probs[k]===0.5).length,
    accuracyExcludingTies:avg(rows.filter(r=>r.probs[k]!==0.5),r=>Number((r.probs[k]>0.5)===Boolean(r.outcome))),
    bins,calibrationError:round(sum(Object.values(bins),b=>b.n*Math.abs(b.predictedYes-b.observedYes))/rows.length),
    exploratory95:k==='market' ? null : intervals(rows,k),
    paper:k==='market' ? null : economics(trades),
    displayedDepthSubset:forward && k!=='market' ? economics(trades.filter(t=>t.supported)) : null,
    largestErrors:rows.toSorted((a,b)=>brier(b.probs[k],b.outcome)-brier(a.probs[k],a.outcome))
      .slice(0,3).map(r=>({ticker:r.ticker,asOf:r.asOf,lockedAt:r.lockedAt,forecastDigest:r.digest,
        settledAt:r.settledAt,pYes:r.probs[k],market:r.probs.market,outcome:r.outcome}))}
}

function weatherDiagnostics(rows) {
  const err = (r,k)=>r.weather.features.models.find(m=>m.id===k).max-r.weather.high
  const bySource = map(sources,k=>({biasF:avg(rows,r=>err(r,k)),maeF:avg(rows,r=>Math.abs(err(r,k)))}))
  const correlations = {}
  for (const [i,a] of sources.entries()) for (const b of sources.slice(i+1)) {
    const dx = r=>err(r,a)-bySource[a].biasF, dy = r=>err(r,b)-bySource[b].biasF
    const denom = Math.sqrt(sum(rows,r=>dx(r)**2)*sum(rows,r=>dy(r)**2))
    correlations[a+' / '+b] = rows.length>=3 && denom>1e-9 ? round(sum(rows,r=>dx(r)*dy(r))/denom) : null
  }
  return {n:rows.length,bySource,correlations}
}

export function summarize(data,forward=false) {
  if (!data.length) return null
  const rows = data.toSorted((a,b)=>dateOf(a.asOf)-dateOf(b.asOf))
  const weather = rows[0].domain === 'weather'
  requireThat(rows.every(r=>r.domain===rows[0].domain) &&
    new Set(rows.map(r=>r.ticker.split('-').slice(0,2).join('-'))).size === rows.length,
    'Duplicate event or mixed domains')
  const models = weather && !forward ? [...keys,'sameRunPrior'] : keys
  const diagnostics = rs=>map(models,k=>errors(rs,k))
  return {n:rows.length,start:rows[0].asOf,end:rows.at(-1).asOf,
    days:new Set(rows.map(day)).size,models:map(models,k=>metrics(rows,k,forward)),
    byDay:grouped(rows,day,diagnostics),
    bySpread:grouped(rows,r=>round(r.yesAsk-r.yesBid)<=0.02?'upTo2c':'over2c',diagnostics),
    byCity:weather ? grouped(rows,r=>r.weather.features.city,rs=>({
      models:diagnostics(rs),unadjustedForecastErrors:weatherDiagnostics(rs)})) : null,
    byStrikeType:weather ? grouped(rows,r=>r.weather.features.strike.strike_type,diagnostics) : null}
}

export function prospective(raw,now=Date.now()) {
  requireThat(raw.endsWith('\n'), 'Incomplete journal')
  const records = raw.trimEnd().split('\n').map(line=>JSON.parse(line))
  requireThat(records[0]?.digest===firstLock, 'Missing first lock')
  const j = new Journal(records,now)
  const outcomes = new Map(records.filter(r=>r.type==='result').map(r=>[r.id,r]))
  const last = records.at(-1)
  const domains = map(['btc','weather'],domain=>{
    const planned = slots.filter(s=>s.domain===domain && s.at>=winnerStart)
    const captured = planned.map(s=>j.entries.get(s.id)).filter(Boolean)
    const locked = captured.filter(r=>r.type==='forecast')
    const settled = locked.filter(r=>outcomes.has(r.id))
    const rows = settled.map(r=>{
      const result = outcomes.get(r.id)
      const data = {...r.row,...r,...result.label,domain}
      return normalize(data,domain==='weather' ? data : null,r,result)
    })
    return {scheduled:planned.length,locked:locked.length,settled:settled.length,
      pending:locked.length-settled.length,missed:captured.length-locked.length,
      missingPastDeadline:planned.filter(s=>s.deadline<=now && !j.entries.has(s.id)).length,
      comparison:summarize(rows,true)}
  })
  return {sha256:sha(raw),records:records.length,lastRecordedAt:last.recordedAt,
    head:last.digest,comparisonStart:new Date(winnerStart).toISOString(),domains}
}

export async function validate(journalPath) {
  const files = ['model-inputs','settled','holdout']
  const content = await Promise.all(files.map(name=>readFile(new URL('./sample/'+name+'.json',import.meta.url),'utf8')))
  const [inputs,initial,held] = content.map(raw=>JSON.parse(raw))
  const originals = [...initial,...held]
  const ids = new Set(originals.map(r=>r.ticker))
  const cities = new Map(inputs.weather.map(r=>[r.ticker,r]))
  const replay = compare(inputs,originals)
  const cohort = rows=>map(['btc','weather'],domain=>summarize(rows.filter(r=>r.domain===domain)
    .map(r=>normalize(r,cities.get(r.ticker)))))
  const code = ['quant-validation.mjs','model-backtest.mjs','winner-paper.mjs','forward-journal.mjs',
    'forward-depth.mjs','../api/_eval.ts','../src/weatherCalibration.ts','../src/weatherOdds.ts']
  const versions = await Promise.all(code.map(f=>readFile(new URL(f,import.meta.url),'utf8')))
  return {
    schema:1,classification:'RESEARCH ONLY',decision:'NO QUALIFIED OPPORTUNITY',
    promotionAllowed:false,actualFills:null,actualNetUsd:null,individualProbabilityIntervals:null,
    inputs:map(files,f=>sha(content[files.indexOf(f)])),
    code:map(code,f=>sha(versions[code.indexOf(f)].replaceAll('\r\n','\n'))),
    methodology:[
      'prior = Current, raw = Revised, winner = Winner + Value. For weather, prior uses the 12 UTC run and sameRunPrior is its 18 UTC historical control from the December 19 audit. Winner uses rolling city corrections on Revised for weather and Current probabilities for BTC. It changes entry rules. The two blends use two-thirds midpoint.',
      'Weather decisions are one hour before the climate day, BTC five minutes before close. Rolling weather updates use the last 21 eligible prior city observations with settlement strictly before cutoff.',
      'Archive results are retrospective matched selections, including post-hoc periods. The prospective comparison begins at Winner launch and includes only locked, resolved, matched events. Missingness can bias scores.',
      'Positive loss deltas are worse than the YES midpoint. Natural log uses a 1e-12 floor. Calibration bins are YES probability deciles numbered 0–9. Calibration error is frequency-weighted absolute deviation.',
      'Exploratory paired 95% intervals use 4000 circular three-day block resamples of UTC decision dates. Calendar gaps have zero observations. Fewer than 10 observed dates or under 50% coverage return null. No multiplicity correction. Not promotion tests.',
      'Paper arithmetic uses one contract at the captured side offer plus a 7% quadratic fee rounded up to cents and $0.005 assumed slippage. Return is net divided by cost. Drawdown uses cumulative reported settlements. Paper net per event includes skips at zero.',
      'Displayed depth only tests observed size and price support. Actual fills, realized returns and calibrated individual probability intervals are unknown. No account data, order placement or production recommendation.',
      'This verifies internal consistency and hashes. Vendor release times, official settlement authenticity and external journal publication time require separate verification.'
    ],
    historical:{original:cohort(replay.rows.filter(r=>ids.has(r.ticker))),
      extension:cohort(replay.rows.filter(r=>!ids.has(r.ticker))),earlier:cohort(replay.weekRows),
      excludedBtc:inputs.btc.length+inputs.week.length-replay.rows.filter(r=>r.domain==='btc').length-replay.weekRows.length},
    prospective:journalPath ? prospective(await readFile(journalPath,'utf8')) : null
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2), options = {}
  for (let i=0;i<args.length;i+=2) {
    requireThat(['--journal','--output'].includes(args[i]) && !(args[i] in options) &&
      args[i+1] && !args[i+1].startsWith('--'),'Usage: node scripts/quant-validation.mjs [--journal FILE] [--output NEW_FILE]')
    options[args[i]] = args[i+1]
  }
  const json = JSON.stringify(await validate(options['--journal']),null,2)+'\n'
  if (options['--output']) await writeFile(options['--output'],json,{flag:'wx'})
  else process.stdout.write(json)
}
