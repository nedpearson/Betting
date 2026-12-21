import {test} from 'node:test'
import assert from 'node:assert/strict'
import {matchedStudy} from './scripts/matched-study.mjs'

const iso = t => new Date(t).toISOString()
const now = Date.parse('2026-02-01T00:00:00Z')
const read = (rows,boundary='2026-01-01') => matchedStudy(rows,boundary,now)
function pair(day, values={}, outcome=1) {
  const at = Date.UTC(2026,0,day,17)
  const close = Date.UTC(2026,0,day+1,4,59)
  const d = {type:'decision',ticker:'KXHIGHNY-26JAN'+String(day).padStart(2,'0')+'-B42.5',
    asOf:iso(at),close:iso(close),yesBid:0.38,yesAsk:0.4,quoteAt:iso(at-1000),minuteAt:iso(at-60000),
    reviewedAt:iso(at-3000),probs:{minutetemp:0.7,astra:0.2,hybrid:0.39},rulesHash:'fixture',...values}
  return [d,{type:'result',ticker:d.ticker,close:d.close,recordedAt:iso(close+600000),
    settledAt:iso(close+300000),outcome,rulesHash:d.rulesHash}]
}

test('same contract, two-sided quotes and exact fee arithmetic across all cohorts',()=>{
  const report = read(pair(1))
  const {market,minutetemp,astra,hybrid} = report.holdout.common
  assert.equal(report.promotionAllowed,false)
  assert.equal(market.brier,0.3721)
  assert.equal(market.paper,null)
  assert.equal(minutetemp.brier,0.09)
  assert.equal(minutetemp.logLoss,Number((-Math.log(0.7)).toFixed(8)))
  assert.equal(minutetemp.calibrationError,0.3)
  assert.equal(minutetemp.brierDelta,-0.2821)
  assert.equal(minutetemp.paper.netUsd,0.575)
  assert.equal(astra.paper.netUsd,-0.645)
  assert.equal(astra.paper.drawdownUsd,0.645)
  assert.equal(hybrid.paper.trades,0)
  assert.equal(hybrid.paper.netUsd,null)
  assert.equal(minutetemp.exploratory95,null)
  assert.ok(!JSON.stringify(report).includes('KXHIGHNY'))
})

test('missing private forecasts, missing books and pending labels stay in denominators',()=>{
  const partial = pair(2,{minuteAt:null,probs:{minutetemp:null,astra:0.5,hybrid:null}})
  const noBook = pair(3,{yesBid:null,yesAsk:null,quoteAt:null})
  const rows = [...pair(1),...partial,...noBook,pair(4)[0]]
  const {holdout:r} = read(rows)
  assert.equal(r.decisions,4)
  assert.equal(r.finalized,3)
  assert.equal(r.matchedCoverage,0.25)
  assert.equal(r.coverage.minutetemp.missing,1)
  assert.equal(r.coverage.market.coverage,0.75)
  assert.equal(r.marketAllQuoted.n,2)
  assert.equal(r.common.astra.n,1)
  assert.equal(r.paired.astra.market.n,2)
  assert.equal(r.paired.astra.model.n,2)
  assert.equal(r.paired.hybrid.market.n,1)
  assert.equal(read(partial).holdout.common.market,null)
  assert.equal(read([]).holdout.matchedCoverage,null)
})

test('chronological split removes labels arriving after development cutoff and clusters whole dates',()=>{
  const rows = Array.from({length:12},(_,i)=>pair(i+1)).flat()
  const r = read(rows,'2026-01-03')
  assert.equal(r.development.decisions,2)
  assert.equal(r.development.finalized,1)
  assert.equal(r.holdout.matched,10)
  assert.equal(r.holdout.matchedDays,10)
  assert.deepEqual(r.holdout.common.minutetemp.exploratory95.brierDelta,[-0.2821,-0.2821])
  assert.equal(read(rows,'2026-01-04').holdout.common.minutetemp.exploratory95,null)
  assert.throws(()=>read(rows,'2026-02-30'),/holdout/)
})

test('reject leakage, malformed identity, stale evidence, invalid prices and replayed or mismatched results',()=>{
  const [d,label] = pair(1)
  const at = Date.parse(d.asOf)
  for (const patch of [{outcome:0},{quoteAt:iso(at-5000)},{quoteAt:iso(at+1)},{minuteAt:iso(at-90*60000)},
    {reviewedAt:null},{reviewedAt:iso(at+1)},{minuteAt:iso(at+1)},{yesAsk:d.yesBid},{yesBid:0.33333},
    {probs:{...d.probs,astra:1.1}},{ticker:'KXBTC15M-26JAN01-15'},{close:iso(at)}])
    assert.throws(()=>read([{...d,...patch}]))
  const mia = {...d,ticker:d.ticker.replace('NY','MIA'),minuteAt:iso(at-20*60000)}
  assert.throws(()=>read([mia]),/MinuteTemp/)
  assert.equal(read([{...d,minuteAt:mia.minuteAt}]).holdout.decisions,1)
  for (const patch of [{ticker:'OTHER'},{rulesHash:'mismatch'},{outcome:2},{settledAt:d.asOf},
    {settledAt:iso(now)},{recordedAt:iso(now+1)},{close:d.asOf}])
    assert.throws(()=>read([d,{...label,...patch}]))
  const [other,otherLabel] = pair(1,{ticker:d.ticker.replace('42.5','44.5')})
  assert.throws(()=>read([d,other,label,otherLabel]),/Contradictory/)
  assert.throws(()=>read([d,d]),/Duplicate/)
  assert.throws(()=>read([d,label,label]),/duplicate/)
  assert.throws(()=>read([pair(2)[0],d]),/unordered/)
})

const outlookVersion = 'weather-outlook-v1'
function outlook(day, values={}, outcome=1) {
  return pair(day, {version:outlookVersion, outlookReview:'clear',outlookStatus:'ready',
    probs:{minutetemp:0.7,astra:0.2,hybrid:0.39,outlook:0.8},...values}, outcome)
}

test('legacy report stays unchanged and outlook scores use their own paired contracts',()=>{
  const legacy = read(pair(1))
  assert.deepEqual(read(pair(1,{version:'weather-comparison-v1'})),legacy)
  assert.equal('version' in legacy,false)
  assert.equal('outlook' in legacy.holdout.common,false)
  const missing = outlook(2,{outlookStatus:'missing_forecast',
    probs:{minutetemp:0.7,astra:0.2,hybrid:0.39,outlook:null}})
  const noNws = outlook(3,{review:'public_inputs_missing',
    probs:{minutetemp:0.7,astra:null,hybrid:null,outlook:0.1}},0)
  const report = read([...outlook(1),...missing,...noNws,
    ...outlook(4,{yesBid:null,yesAsk:null,quoteAt:null}),outlook(5)[0]])
  assert.equal(report.version,outlookVersion)
  assert.equal(report.promotionAllowed,false)
  assert.equal(report.development.common.outlook,null)
  assert.match(report.notes[1],/five-way/)
  const {common,paired,matched,coverage} = report.holdout
  assert.equal(matched,1)
  assert.equal(common.outlook.brier,0.04)
  assert.equal(common.outlook.paper.netUsd,0.575)
  assert.equal(common.market.n,1)
  assert.equal(coverage.outlook.coverage,0.8)
  assert.equal(paired.outlook.market.n,2)
  assert.equal(paired.outlook.model.n,2)
  assert.equal(paired.outlook.model.brier,0.025)
  assert.equal(paired.outlook.market.brier,0.2621)
  assert.equal(paired.outlook.model.paper.netUsd,0.93)
  assert.equal(paired.minutetemp.market.n,3)
  assert.equal(paired.hybrid.market.brier,0.3721)
  assert.equal(JSON.stringify(report).includes('KXHIGHNY'),false)
})

test('outlook evidence and labels must match the version, ticker and capture clock',()=>{
  const [d,label] = outlook(1)
  const at = Date.parse(d.asOf)
  for (const patch of [{version:undefined},{version:'weather-comparison-v1'},{version:'weather-outlook-v2'},
    {outlookReview:'gap'},{outlookReview:null},{outlookStatus:'conflict'},{outlookStatus:'unknown'},
    {probs:{...d.probs,outlook:null}},{probs:{...d.probs,outlook:1.1}},{probs:pair(1)[0].probs},
    {station:'KLAX'},{minuteAt:null},{minuteAt:iso(at-90*60000)},{reviewedAt:null},
    {reviewedAt:iso(at-90000)},{reviewedAt:iso(at+1)}]) assert.throws(()=>read([{...d,...patch}]))
  for (const status of ['missing_high','conflict','unreviewed','missing_forecast','expired']) {
    const missing = {...d,outlookStatus:status,probs:{...d.probs,outlook:null}}
    assert.equal(read([missing,label]).holdout.coverage.outlook.missing,1)
    assert.throws(()=>read([{...missing,outlookReview:''}]))
  }
  assert.throws(()=>read([...pair(1),...outlook(2)]),/Mixed/)
  assert.throws(()=>read([...outlook(1),...pair(2,{version:'weather-comparison-v1'})]),/Mixed/)
  assert.throws(()=>read([d,{...label,version:'weather-comparison-v1'}]),/unmatched/)
  assert.throws(()=>read([d,{...label,ticker:label.ticker.replace('42.5','44.5')}]),/unmatched/)
  assert.equal(read([d,{...label,version:outlookVersion}]).holdout.common.outlook.n,1)
})
