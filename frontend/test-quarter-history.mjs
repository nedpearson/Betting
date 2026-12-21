import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { featuredSeries } from './api/_terminal.ts'
import { atMinute, bookAt, gapTest, label, replay } from './scripts/quarter-history.mjs'
import archive from './src/quarterHistory.json' with {type:'json'}

const series = 'KXBTC15M'
const open = Date.parse('2026-02-01T00:00:00Z')/1000, close = open+900, at = close-300
const iso = t => new Date(t*1000).toISOString()
const prefix = "If the simple average of the sixty seconds of CF Benchmarks' BRTI before 7:15 PM EST on Jan 31, 2026 is at least "
const suffix = ', then the market resolves to Yes.'
const market = {
  series_ticker:series, ticker:series+'-26JAN311915-15', event_ticker:series+'-26JAN311915',
  market_type:'binary', status:'finalized', strike_type:'greater_or_equal', floor_strike:100,
  open_time:iso(open), close_time:iso(close), settlement_ts:iso(close+60),
  expiration_value:'100.00', result:'yes', settlement_value_dollars:'1.0000',
  rules_primary:prefix+"the simple average of the sixty seconds of CF Benchmarks' BRTI before 7:00 PM EST on January 31, 2026"+suffix,
}
const candle = (end, bid, ask) => ({end_period_ts:end, yes_bid:{close_dollars:bid}, yes_ask:{close_dollars:ask}})
const yes = candle(at,'0.62','0.65'), no = candle(at+60,'0.09','0.11')
const near = (a,b) => assert.ok(Number.isFinite(a) && Math.abs(a-b)<1e-7, a+' differs from '+b)

test('only a single exact completed minute contributes a book, with bands measured on the favorite side',()=>{
  assert.deepEqual(bookAt([no,yes],at), {yesBid:0.62,yesAsk:0.65,mid:0.635,side:'yes',band:6})
  assert.deepEqual(bookAt([no],at+60), {yesBid:0.09,yesAsk:0.11,mid:0.10,side:'no',band:9})
  for (const rows of [[],[no],[yes,yes],[candle(at,'0','0.65')],[candle(at,'0.62','0.62')],
    [candle(at,'0.7','0.69')],[candle(at,'0.62001','0.63')],[candle(at,'0.62',null)]])
    assert.equal(bookAt(rows,at), null)
  for (const row of [candle(at,'0.6199','0.65'),candle(at,'0.50','0.51'),candle(at,'0.49','0.50')])
    assert.equal(bookAt([row],at).side, null)
})

test('settlement requires a verified series, index, direction, 900-second window and matching binary payout',()=>{
  const check = patch => label({...market,...patch},series,close+60)
  assert.equal(check({}).outcome,1)
  assert.equal(check({rules_primary:prefix+'100.00'+suffix}).outcome,1)
  assert.equal(check({result:'no',expiration_value:'99.99',settlement_value_dollars:'0.0000'}).outcome,0)
  for (const patch of [{series_ticker:'KXETH15M'},{status:'active'},{strike_type:'greater'},
    {open_time:iso(open+1)},{settlement_ts:iso(close-1)},{settlement_ts:iso(close+61)},
    {settlement_value_dollars:'0.0000'},{expiration_value:'99.99'},{result:'void'},
    {rules_primary:prefix+'101'+suffix},{rules_primary:market.rules_primary.replaceAll('BRTI','ETHUSDRTI')},
    {rules_primary:market.rules_primary.replace('at least','less than')},{rules_primary:''}])
    assert.equal(check(patch),null)
})

test('one-minute delay keeps the original side, reprices its fee and never uses the close or rescues a skip',()=>{
  const result = label(market,series,close+60)
  const r = atMinute(result,[yes,no],5)
  assert.equal(r.trade.side,'yes')
  assert.equal(r.trade.fee,0.02)
  near(r.trade.cost,0.675)
  near(r.trade.net,0.325)
  assert.equal(r.delayed.side,'yes')
  assert.equal(r.delayed.price,0.11)
  assert.equal(r.delayed.fee,0.01)
  near(r.delayed.net,0.875)
  const reverse = atMinute(result,[{...no,end_period_ts:at},{...yes,end_period_ts:at+60}],5)
  assert.equal(reverse.trade.side,'no')
  near(reverse.trade.net,-0.925)
  assert.equal(reverse.delayed.side,'no')
  near(reverse.delayed.net,-0.405)
  assert.equal(atMinute(result,[no],5),null)
  assert.equal(atMinute(result,[yes],5).delayed,null)
  assert.equal(atMinute(result,[candle(at,'0.49','0.51'),no],5).delayed,null)
  assert.equal(atMinute(result,[{...yes,end_period_ts:close-60},{...no,end_period_ts:close}],1).delayed,null)
  for (const minute of [0,1.5,15]) assert.throws(()=>atMinute(result,[yes],minute),/Invalid decision time/)
})

test('offline receipts reproduce one event and reject duplicate markets or candle series without external reads',async t=>{
  const tmp = await mkdtemp(join(tmpdir(),'quarter-test-'))
  t.after(()=>rm(tmp,{recursive:true,force:true}))
  const fetch = t.mock.method(globalThis,'fetch',()=>{throw Error('unexpected network call')})
  t.mock.method(Date,'now',()=>Date.parse('2026-03-02T00:00:00Z'))
  const week = 7*86400
  const receipt = (url,data) => JSON.stringify({receivedAt:'2026-03-01T02:00:00Z',url:'https://external-api.kalshi.com/trade-api/v2/'+url,data})
  const listing = (from,id,markets) => writeFile(join(tmp,iso(from).slice(0,10),'listings-'+id+'.json'),
    receipt('markets?series_ticker='+id+'&status=settled&limit=1000&min_settled_ts='+from+'&max_settled_ts='+(from+week+3600),{cursor:'',markets}))
  for (let from=open;from<open+4*week;from+=week) {
    await mkdir(join(tmp,iso(from).slice(0,10)))
    for (const id of featuredSeries) await listing(from,id,from===open&&id===series?[market]:[])
  }
  const candles = markets => writeFile(join(tmp,'2026-02-01','candles-'+open+'.json'),
    receipt('markets/candlesticks?market_tickers='+market.ticker+'&start_ts='+open+'&end_ts='+(open+10800)+'&period_interval=1',{markets}))
  const row = {market_ticker:market.ticker,candlesticks:[yes,no]}
  const run = ()=>replay('2026-02-28',tmp,true)
  await candles([row])
  const data = await run()
  assert.deepEqual(data.buckets[series+'/5/yes/6'],[1,1,1,0.325])
  assert.deepEqual(data.buckets[series+'/4/no/9'],[1,0,1,-0.925])
  assert.deepEqual(data.summary[5].all.delayed,{trades:1,net:0.875})
  await candles([row,row])
  await assert.rejects(run(),/Bad candle identity/)
  await listing(open,series,[market,{...market,ticker:market.ticker+'X'}])
  await assert.rejects(run(),/Ambiguous market/)
  assert.equal(fetch.mock.callCount(),0)
})

test('shipped archive reconciles all bucket counts, fee and slippage charges, wins, and simulated net across assets',()=>{
  const {coverage,summary,buckets} = archive
  assert.equal(archive.schema,1)
  assert.equal(Date.parse(archive.through)-Date.parse(archive.from),27*86400000)
  assert.equal(coverage.expected,28*96*featuredSeries.length)
  assert.equal(coverage.listed,coverage.finalized+coverage.rejected)
  assert.ok(coverage.listed<=coverage.expected && coverage.finalized>0)
  const sums = new Map()
  for (const [key,[n,wins,days,net]] of Object.entries(buckets)) {
    const [id,minutes,side,band] = key.split('/')
    assert.ok(featuredSeries.includes(id) && /^(?:[1-9]|1[0-4])$/.test(minutes) && ['yes','no'].includes(side) && /^[5-9]$/.test(band))
    assert.ok([n,wins,days].every(Number.isSafeInteger) && wins>=0 && wins<=n &&
      days>0 && days<=Math.min(n,28) && n<=days*96 && Number.isFinite(net))
    const k = id+'/'+minutes, sum = sums.get(k) || {trades:0,wins:0,net:0}
    sum.trades+=n; sum.wins+=wins; sum.net+=net
    sums.set(k,sum)
  }
  for (const minutes of [2,5,10]) {
    const group = summary[minutes], rows = featuredSeries.map(id=>group[id])
    for (const id of featuredSeries) {
      const totals = sums.get(id+'/'+minutes)
      for (const k of ['wins','trades','net']) near(group[id][k],totals[k])
    }
    assert.ok(group.all.quotes<=coverage.finalized)
    for (const r of [group.all,...rows]) {
      assert.ok(r.wins<=r.trades && r.trades<=r.quotes && r.delayed.trades<=r.trades)
      assert.ok(r.fees>=0.01*r.trades-1e-7 && r.fees<=0.02*r.trades+1e-7)
      near(r.fees*100,Math.round(r.fees*100))
      near(r.net,r.wins-r.cost)
      near(r.net,r.beforeCosts-r.fees-r.trades*0.005)
    }
    for (const k of ['quotes','trades','wins','fees','net','cost','beforeCosts'])
      near(group.all[k],rows.reduce((sum,r)=>sum+r[k],0))
    for (const k of ['trades','net']) near(group.all.delayed[k],rows.reduce((sum,r)=>sum+r.delayed[k],0))
  }
})

test('gap replay excludes future settlements and the test week from fitting, scores both sides at the actual ask',()=>{
  const split=open+21*86400
  const entry=(time,outcome)=>({open:time,available:iso(time+1000),outcome,series,
    band:6,probs:{market:.645},sides:{favorite:'yes'},yesBid:.64,yesAsk:.65})
  const training=Array.from({length:30},(_,i)=>entry(open+Math.floor(i/3)*86400+i%3*900,1))
  const event=entry(split,1)
  const a=gapTest([...training,event],split)
  assert.deepEqual(a.buffered,{trades:1,yes:1,wins:1,net:.325,outlay:.675})
  assert.equal(gapTest([...training.slice(1),event],split).matched,0)
  assert.equal(gapTest([{...training[0],available:iso(split)},...training.slice(1),event],split).matched,0)
  assert.equal(gapTest([...training.map(x=>({...x,open})),event],split).matched,0)
  const inverse=training.map(x=>({...x,outcome:0}))
  assert.deepEqual(gapTest([...inverse,event],split).buffered,{trades:1,yes:0,wins:0,net:-.385,outlay:.385})
  assert.equal(gapTest([...inverse,{...event,outcome:0}],split).buffered.yes,0)
  assert.equal(gapTest([...training,{...event,series:'KXETH15M'}],split).matched,0)
})
