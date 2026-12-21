import test from 'node:test'
import assert from 'node:assert/strict'
import {featuredSeries} from './api/_terminal.ts'
import {iso,seal} from './scripts/live-evidence.mjs'
import {lock,replay,settle} from './scripts/quarter-paper.mjs'

const series = featuredSeries[0]
const open = Date.parse('2026-12-21T00:00:00Z'), close = open+900000
const at = open+30000
const market = {event_ticker:series+'-EV',ticker:series+'-EV-15',status:'active',
  open_time:iso(open),close_time:iso(close),floor_strike:100,strike_type:'greater_or_equal',
  rules_primary:'Fixture',quote_source:'orderbook_fp',yes_bid:'0.6100',yes_ask:'0.6400',
  no_bid:'0.3600',no_ask:'0.3900',yes_bid_size:'3',yes_ask_size:'1'}
const snapshot = {series,market,fetched_at:iso(at-500)}
const final = {...market,status:'finalized',settlement_ts:iso(close+1000),result:'yes',settlement_value_dollars:'1.0000'}
const capture = seal([],{type:'capture',at:iso(at),snapshots:[snapshot,...featuredSeries.slice(1).map(series=>({series,market:null}))]})

test('one fresh two-sided depth observation per series and window',()=>{
  const row = lock(snapshot,at)
  assert.equal(row.probs.market,0.625)
  assert.ok(Math.abs(row.probs.weighted-0.6325) < 1e-12)
  for (const patch of [{quote_source:null},{ticker:'OTHER'},{floor_strike:null},{close_time:iso(close+1)},
    {no_ask:'0.2000'},{yes_ask_size:'0'},{yes_bid_size:null},{status:'finalized'},{result:'yes'}]) {
    assert.throws(()=>lock({...snapshot,market:{...market,...patch}},at))
  }
  for (const t of [at-501,at+4500,close]) assert.throws(()=>lock(snapshot,t))
  assert.throws(()=>replay([capture,seal([capture],{type:'capture',snapshots:capture.snapshots,at:iso(at+1)})],close),/Duplicate/)
})

test('only exact finalized outcomes count, delayed or inconsistent evidence cannot leak',()=>{
  const row = lock(snapshot,at)
  assert.equal(settle(row,market,at),null)
  assert.throws(()=>settle(row,final,close))
  for (const patch of [{ticker:market.ticker+'0'},{floor_strike:101},{rules_primary:'Changed'},{settlement_ts:iso(at)},
    {settlement_value_dollars:'0.0000'},{result:'void'},{open_time:iso(open+1)}])
    assert.throws(()=>settle(row,{...final,...patch},close+2000))
  const result = settle(row,final,close+2000)
  const entry = {type:'result',at:iso(close+2000),...result}
  const records = [capture,seal([capture],entry)]
  assert.throws(()=>replay(records,close+1999),/Invalid journal/)
  assert.throws(()=>replay([capture,seal([capture],{...entry,rules:'other'})],close+2000),/Unmatched/)
  assert.throws(()=>replay([...records,seal(records,entry)],close+2000),/Unmatched/)
  assert.throws(()=>replay([capture,{...records[1],outcome:0}],close+2000),/Invalid journal/)
  const pending = replay([capture],at).report
  assert.equal(pending.pending,1)
  assert.equal(pending.midpoint,null)
  assert.equal(pending.coverage,1/featuredSeries.length)
  const r = replay(records,close+2000).report
  assert.equal(r.settled,1)
  assert.equal(r.pending,0)
  assert.equal(r.midpoint.brier,0.140625)
  assert.equal(r.midpoint.logLoss,Number((-Math.log(0.625)).toFixed(6)))
  assert.equal(r.midpoint.calibrationError,0.375)
  assert.equal(r.sizeWeighted.brier,0.135056)
  assert.equal(r.favoritePaper.netUsd,0.335)
})

test('fractional displayed size or a tie abstains, NO costs use the actual ask',()=>{
  const no = {...market,yes_bid:'0.3600',yes_ask:'0.3900',no_bid:'0.6100',no_ask:'0.6400'}
  const side = m=>lock({...snapshot,market:m},at).sides.market
  assert.equal(side(no),'no')
  assert.equal(side({...no,yes_bid_size:'0.99'}),null)
  assert.equal(side({...market,yes_ask_size:'0.99'}),null)
  assert.equal(side({...market,yes_bid:'0.4900',yes_ask:'0.5100',no_bid:'0.4900',no_ask:'0.5100'}),null)
  const input = {...snapshot,market:no}
  const row = seal([],{type:'capture',at:iso(at),snapshots:[input,...capture.snapshots.slice(1)]})
  const result = settle(lock(input,at),{...final,result:'no',settlement_value_dollars:'0.0000'},close+2000)
  const label = seal([row],{type:'result',at:iso(close+2000),...result})
  const {report} = replay([row,label],close+2000)
  assert.equal(report.favoritePaper.netUsd,0.335)
  assert.equal(report.bySeries[series].midpoint.brier,0.140625)
})

test('score all books but skip wide, late or split favorites and inadequate opposing depth',()=>{
  const cases = [
    [{yes_bid:'0.6000',no_ask:'0.4000'},at],
    [{yes_bid:'0.5000',yes_ask:'0.5200',no_bid:'0.4800',no_ask:'0.5000'},at],
    [{yes_bid_size:'0.50'},at],
    [{},close-30000],
  ]
  for (const [change,t] of cases) {
    const row=lock({...snapshot,market:{...market,...change},fetched_at:iso(t-10)},t)
    assert.equal(row.sides.market,null)
    assert.ok(row.probs.market > 0.5)
  }
  assert.equal(lock({...snapshot,fetched_at:iso(close-30010)},close-30001).sides.market,'yes')
})
