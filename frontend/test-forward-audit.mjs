import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Journal, slots, iso } from './scripts/forward-journal.mjs'
import { forwardAudit } from './scripts/forward-audit.mjs'

const first = JSON.parse(readFileSync(new URL('./scripts/sample/forward-first.json',import.meta.url)))
const lines = j => j.records.map(r=>JSON.stringify(r)).join('\n')+'\n'
function fixture() {
  const j = new Journal()
  const original = j.lock(slots[0],first.row,j.evaluate(slots[0],first.row),null,Date.parse(first.recordedAt))
  j.resolve(original,{outcome:0,settledAt:first.row.close},Date.parse(first.row.close))
  j.append({type:'missed',id:slots[1].id},slots[1].deadline)
  return j
}

function lock(j, slot, hour, size) {
  const row = {...first.row, asOf:iso(slot.at), close:slot.close,
    ranges:first.row.ranges.map(r => ({...r,ticker:r.ticker.replace('1720','17'+hour),ask:Math.max(r.ask,0.2)}))}
  const depth = {observedAt:row.asOf, yes:{ask:0.60,size:1}, no:{ask:0.41,size}}
  return j.lock(slot,row,j.evaluate(slot,row),depth,slot.at)
}

test('the digest rejects truncation, changed records, and repeated events across slots',async()=>{
  const j = fixture()
  const raw = lines(j)
  await assert.rejects(forwardAudit(raw.trimEnd()),/incomplete journal/)
  await assert.rejects(forwardAudit(raw.replace('"outcome":0','"outcome":1')),/journal chain/)
  lock(j,slots[2],20,1)
  await assert.rejects(forwardAudit(lines(j)),/Duplicate forecast event/)
})

test('score only matched results and never filter the main sample on book support',async()=>{
  const j = fixture()
  for (const [i,outcome] of [[2,0],[3,1]]) {
    const slot = slots[i]
    const entry = lock(j,slot,20+i,outcome ? 0.5 : 1)
    assert.equal(entry.sides.winner,'no')
    j.resolve(entry,{outcome,settledAt:slot.close},Date.parse(slot.close))
  }
  j.append({type:'missed',id:slots[4].id},slots[4].deadline)
  lock(j,slots[6],24,1)
  const summary = await forwardAudit(lines(j))
  const { all, forward } = summary
  assert.equal(summary.promotionAllowed,false)
  assert.deepEqual(all.combined,{recorded:4,settled:3,pending:1,missed:2,missingPastDeadline:1})
  assert.equal(forward.weather.models,null)
  assert.equal(forward.weather.missed,1)
  assert.equal(forward.combined.settled,2)
  assert.equal(forward.combined.pending,1)
  assert.deepEqual(forward.combined.models,forward.btc.models)
  const {market,winner,prior} = forward.combined.models
  assert.equal(market.paper,null)
  assert.equal(market.brier,0.259025)
  assert.equal(winner.exploratory95,null)
  assert.equal(prior.paper.netUsd,null)
  const p = winner.paper
  assert.deepEqual([p.trades,p.wins,p.observed,p.supported,p.supportedNetUsd],[2,1,2,1,0.565])
  assert.deepEqual([p.costUsd,p.feesUsd,p.netUsd],[0.87,0.04,0.13])
  assert.deepEqual(summary,await forwardAudit(lines(j)))
})

test('reproduce the pooled historical decisions once without inventing depth or precision',async()=>{
  const {historical,forward} = await forwardAudit(lines(fixture()))
  assert.equal(forward.combined.models,null)
  const {btc,weather,combined,excludedBtc} = historical
  assert.deepEqual([btc.settled,weather.settled,combined.settled,excludedBtc],[305,156,461,4])
  const {winner,market} = combined.models
  assert.deepEqual([winner.paper.trades,winner.paper.wins,winner.paper.netUsd],[111,59,5.465])
  assert.equal(winner.paper.supported,null)
  assert.equal(market.brier,0.20675521)
  assert.ok(winner.brier > market.brier && winner.logLoss > market.logLoss)
  for (const group of [btc,weather,combined]) {
    const [lo,hi] = group.models.winner.exploratory95.paperNetUsdPerEvent
    assert.ok(lo<0 && hi>0)
  }
})
