import test from 'node:test'
import assert from 'node:assert/strict'
import {featuredSeries} from './api/_terminal.ts'
import {atMinute} from './scripts/quarter-history.mjs'
import {audit,clusters,riskSummary} from './scripts/quarter-clusters.mjs'

const start=Date.parse('2026-11-23T00:00:00Z')/1000
const iso=t=>new Date(t*1000).toISOString()
const bar=(at,bid,ask)=>({end_period_ts:at,yes_bid:{close_dollars:bid},yes_ask:{close_dollars:ask}})
function group(open,y,bids=['0.60','0.60','0.60','0.60'],ask='0.62') {
  return featuredSeries.map((series,i)=>atMinute({series,open,close:open+900,available:iso(open+901),outcome:y},
    [bar(open+600,bids[i],ask),bar(open+660,'0.20','0.22')],5))
}

test('loss clustering aligns exact windows and treats same-time resolution as a single equity movement',()=>{
  const rows=[...group(start,1),...group(start+86400,0)]
  const {pairs,fourWay:f}=clusters(rows.reverse())
  const pair=pairs['KXBTC15M/KXETH15M']
  assert.deepEqual(pair,{quoted:2,direction:1,favorites:2,correct:1,net:1})
  assert.deepEqual(f.windowsByNumberOfLosses,[1,0,0,0,1])
  assert.equal(f.allLoseRate,0.5)
  assert.equal(f.independentAllLoseRate,0.0625)
  assert.equal(f.all.net,-1.16)
  assert.equal(f.one.net,-0.29)
  assert.equal(f.one.picks.KXBTC15M,2)
  assert.equal(f.all.drawdown,2.58)
  assert.equal(f.all.losingDays,1)
  assert.deepEqual(f.all.worstDay,{utc:'2026-11-24',net:-2.58})
})

test('selection uses only the original spread, holds the side through a reversal and drops unmatched delays',()=>{
  const rows=group(start,1,['0.60','0.61','0.60','0.60'])
  const {fourWay:f}=clusters(rows)
  assert.equal(f.one.picks.KXETH15M,1)
  assert.equal(f.one.net,0.355)
  assert.equal(f.delayMatched.oneDelayed.net,0.755)
  assert.equal(f.delayMatched.oneDelayed.picks.KXETH15M,1)
  rows[3].delayed=null
  assert.equal(clusters(rows).fourWay.delayMatched.windows,0)
  rows[3].trade=null
  const subset=clusters(rows)
  assert.equal(subset.fourWay.windows,0)
  assert.equal(subset.allEligibleTrades,3)
  assert.equal(subset.pairs['KXBTC15M/KXXRP15M'].correct,null)
  assert.equal(subset.fourWay.one.net,null)
})

test('a correct favorite can still lose money after costs and missing or duplicate legs are never imputed',()=>{
  const rows=group(start,1,Array(4).fill('0.997'),'0.999')
  const {fourWay:f}=clusters(rows)
  assert.equal(f.one.winRate,1)
  assert.equal(f.one.costAtLeastPayout,1)
  assert.equal(f.all.unprofitableWins,4)
  assert.equal(f.all.profitableTrades,0)
  assert.equal(f.one.net,-0.014)
  assert.equal(clusters(rows.slice(1)).fourWay.windows,0)
  assert.throws(()=>clusters([...rows,rows[0]]),/Duplicate/)
  assert.throws(()=>clusters([{...rows[0],asOf:iso(start+660)}]),/mismatched/)
})

test('missing archive fails without a network fallback',async t=>{
  const network=t.mock.method(globalThis,'fetch',()=>{throw Error('Unexpected network call')})
  await assert.rejects(audit('2026-01-01','does-not-exist'),{code:'ENOENT'})
  assert.equal(network.mock.callCount(),0)
})

test('dashboard aggregate reports matched windows only, excluding partial books, timestamps and contract rows',()=>{
  const rows=[...group(start,0),...group(start+900,1),...group(start+1800,0).slice(1)]
  const range={from:'2026-11-23',through:'2026-12-20'}
  assert.deepEqual(riskSummary({...range,...clusters(rows)}),{
    ...range,windows:2,allLost:1,independentAllLoseRate:0.0625,trades:8,unprofitableWins:0,
  })
  assert.throws(()=>riskSummary(clusters([])),/Missing matched windows/)
})
