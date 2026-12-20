import test from 'node:test'
import assert from 'node:assert/strict'
import { loadArchive, normalize, replay, report, estimate } from './scripts/weather-challenger.mjs'

const archive=loadArchive()
const rows=replay(archive)
const summary=report(archive,rows)

test('matches the historical November and December midpoint benchmark',()=>{
  assert.equal(summary.training,232)
  assert.equal(summary.excluded.length,4)
  assert.equal(summary.days,39)
  assert.equal(summary.evaluation,156)
  assert.equal(summary.byMonth['2026-11'].market.n,112)
  assert.equal(summary.byMonth['2026-12'].market.n,44)
  assert.equal(summary.byMonth['2026-11'].market.brier.toFixed(4),'0.2408')
  assert.equal(summary.byMonth['2026-12'].market.brier.toFixed(4),'0.2380')
  assert.equal(summary.promotion,false)
  assert.equal(summary.status,'RESEARCH ONLY')
  for(const m of Object.values(summary.overall)){
    assert.equal(m.n,156)
    assert(Number.isFinite(m.logLoss))
    assert(m.deltaBrier95[0]<=m.deltaBrier95[1])
    assert.equal(m.bins.reduce((n,b)=>n+b.n,0),156)
  }
})

test('invalid source, quote, contract, outcome or UTC cycle aborts the replay',()=>{
  for(const alter of [
    x=>x.features.models.pop(),
    x=>x.features.models[2].id=x.features.models[1].id,
    x=>x.features.models[0].bias=null,
    x=>x.features.models[0].max=NaN,
    x=>x.features.city='lax',
    x=>x.yesBid=x.yesAsk,
    x=>x.yesAsk=null,
    x=>x.ticker=x.ticker.replace('B60.5','B61.5'),
    x=>x.features.strike.floor_strike++,
    x=>x.outcome=1-x.outcome,
    x=>x.asOf=x.asOf.slice(0,-1),
    x=>x.features.run=x.asOf,
    x=>x.highSettledAt=x.asOf,
    x=>x.settledAt=x.asOf,
  ]) {
    const row=structuredClone(archive.weather[0])
    alter(row)
    assert.throws(()=>normalize({...archive,weather:[row]}))
  }
})

test('missing training data, late training labels and duplicate city-days rejected',()=>{
  const a=loadArchive()
  a.training.observations[0].settledAt=a.training.cutoff
  assert.throws(()=>normalize(a),/cutoff/)
  const b=loadArchive()
  b.training.observations.pop()
  assert.throws(()=>normalize(b),/counts/)
  assert.throws(()=>normalize({...archive,weather:[archive.weather[0],archive.weather[0]]}),/Duplicate/)
})

test('joint station weights constrained and intervals ordered for every market',()=>{
  for(const r of rows) {
    assert(r.latestFitLabel<r.asOf)
    assert(r.fit.weights.every(w=>w>=0 && w<=1))
    assert(Math.abs(r.fit.weights.reduce((a,b)=>a+b,0)-1)<1e-10)
    assert.equal(r.scores.hybrid.p,.8*r.mid+.2*r.scores.ensemble.p)
    for(const s of Object.values(r.scores)) {
      assert(s.p>=0 && s.p<=1)
      if(s.deleteWeekRange)assert(s.deleteWeekRange[0]<=s.p && s.p<=s.deleteWeekRange[1])
      if(s.highP05P95)assert(s.highP05P95[0]<s.highP05P95[1])
    }
  }
})

test('no current label, next-day unresolved label or input-order leakage',()=>{
  const a=loadArchive(), row=a.weather[0]
  row.high=60
  row.outcome=1
  row.highSettledAt='2026-11-03T05:00:00.000Z'
  a.weather=a.weather.slice(0,12).reverse()
  const b=structuredClone(a)
  b.weather.at(-1).high=59
  b.weather.at(-1).outcome=0
  const first=replay(a), second=replay(b)
  for(const [i,r] of first.entries()){
    if(r.asOf<=row.highSettledAt) {
      assert.deepEqual(r.scores,second[i].scores)
      assert.deepEqual(r.fit,second[i].fit)
    } else assert.notDeepEqual(r.fit,second[i].fit)
  }
  assert.deepEqual(first[0].scores,rows[0].scores)
})

test('two tails and a 2-degree middle bracket form one coherent distribution',()=>{
  const prev=Array.from({length:48},(_,i)=>({week:Math.floor(i/7),city:i%2?'mia':'nyc',err:{mean:i%6-2}}))
  const strikes=[['less',null,60],['between',60,61],['greater',61,null]]
  const p=strikes.map(([strike_type,floor_strike,cap_strike])=>
    estimate(prev,'mia',60,'mean',{strike_type,floor_strike,cap_strike}).p)
  assert(Math.abs(p.reduce((a,b)=>a+b,0)-1)<1e-12)
  assert.throws(()=>estimate(prev,'chi',60,'mean',{strike_type:'less',floor_strike:null,cap_strike:60}),/Insufficient/)
})
