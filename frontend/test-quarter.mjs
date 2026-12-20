import test from 'node:test'
import assert from 'node:assert/strict'
import {shortSeries,currentWindow,terminal} from './api/_terminal.ts'
const series='KXTEST15M'
const start=Date.parse('2026-12-20T06:00:00Z')
const iso=n=>new Date(n).toISOString()
const market=i=>({event_ticker:series+'-'+i,ticker:series+'-'+i+'-00',status:'active',
  open_time:iso(start+i*900000),close_time:iso(start+(i+1)*900000),
  rules_primary:'Fixture',floor_strike:100+i,yes_ask_dollars:i?'0.42':'0.76'})
const choose=(markets,now=start,cursor='')=>currentWindow({markets,cursor},series,now)
test('catalog selects candidates by metadata and deduplicates tickers',()=>{
  assert.deepEqual(shortSeries({series:[{ticker:series},{ticker:series},{ticker:'ABC',title:'Oil 15-minute'},{ticker:'XYZ',title:'Oil daily'}]}),[['ABC','Oil 15-minute'],[series,series]])
})
test('the close is exclusive and new windows never inherit quotes or strikes',()=>{
  const rows=[market(0),market(1)]
  assert.equal(choose(rows,start-1),null)
  assert.equal(choose(rows,start+899999).yes_ask,'0.76')
  const next=choose(rows,start+900000)
  assert.equal(next.ticker,market(1).ticker)
  assert.equal(next.floor_strike,101)
  assert.equal(next.yes_ask,'0.42')
  assert.equal(choose(rows,start+1800000),null)
})
test('ambiguous, malformed, incomplete or unverified windows fail closed',()=>{
  const m=market(0)
  assert.equal(choose([m,m]),null)
  for(const change of [{floor_strike:null},{rules_primary:' '},{status:'paused'},{result:'yes'},{close_time:iso(start+60000)}])
    assert.equal(choose([{...m,...change}]),null)
  for(const change of [{ticker:'X'},{event_ticker:'OTHER'},{series_ticker:'OTHER'},{open_time:'bad'}])
    assert.throws(()=>choose([{...m,...change}]))
  assert.throws(()=>choose([m],start,'next'))
})
test('read-only handler binds catalog to selected series and rejects unknown IDs',async t=>{
  const requests=[]
  t.mock.method(globalThis,'fetch',async url=>{
    requests.push(url)
    return Response.json(url.endsWith('/series')?{series:[{ticker:series}]}:{markets:[],cursor:''})
  })
  const res={status(code){this.code=code;return this},json(body){return body}}
  const call=(id,method='GET')=>terminal({method,query:{view:'quarter',series:id}},res)
  await call(series,'POST');assert.equal(res.code,405)
  await call('OTHER');assert.equal(res.code,400)
  assert.equal((await call(series)).market,null)
  assert.equal(requests.length,2)
  assert.equal(new URL(requests[1]).searchParams.get('series_ticker'),series)
})

import {fresh} from './src/components/liveSession.ts'
test('snapshot expires at five seconds even if the last render clock stalled',t=>{
  t.mock.method(Date,'now',()=>start)
  assert.equal(fresh(iso(start-4999),start,5000),true)
  assert.equal(fresh(iso(start-5000),start-5000,5000),false)
  assert.equal(fresh(iso(start+2000),start,5000),false)
  assert.equal(fresh('bad',start,5000),false)
  assert.equal(fresh(iso(start),start+5000,5000),false)
})
