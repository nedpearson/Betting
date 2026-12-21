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

import {featuredSeries, featuredSnapshot} from './api/_terminal.ts'
import {build} from 'esbuild'
import {fileURLToPath} from 'node:url'
import {randomBytes} from 'node:crypto'

function fixture(t, index) {
  let now = start + index * 900000 + 3000
  t.mock.method(Date, 'now', () => now)
  const requests = []
  const f = {
    requests, move(ms) { now += ms },
    list: m => ({markets:[m],cursor:''}),
    detail: m => m,
    book: () => ({
      orderbook_fp: {yes_dollars:[['0.4812','7.00']], no_dollars:[['0.5100','3.25']]},
    }),
    headers: () => ({date:new Date(now).toUTCString()}),
  }
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const u = new URL(url)
    requests.push({url,init})
    const ticker = u.searchParams.get('series_ticker') || u.pathname.split('/')[4].split('-')[0]
    const i = Math.floor((now - start) / 900000)
    const m = JSON.parse(JSON.stringify(market(i)).replaceAll(series, ticker))
    if (u.pathname.endsWith('/markets')) return Response.json(f.list(m,ticker))
    if (u.pathname.endsWith('/orderbook')) return Response.json(f.book(ticker), {headers:f.headers()})
    return Response.json({market:f.detail(m,ticker)})
  })
  return f
}
const response = () => ({
  status(code) {this.code=code;return this}, json(body) {return body},
  setHeader(name,value) {this[name] = value},
})
const featured = res => terminal({method:'GET',query:{view:'quarter',series:'featured'}}, res)

test('featured scans four series without a catalog read and coalesces simultaneous requests', async t => {
  const f = fixture(t, 20)
  const res = response()
  const [page, parallel] = await Promise.all([featured(res), featured(response())])
  assert.equal(res.code, 200)
  assert.deepEqual(page, parallel)
  assert.equal(f.requests.length, 12)
  assert.equal(f.requests.filter(r => r.url.endsWith('/orderbook?depth=1')).length, 4)
  assert.ok(f.requests.every(({url, init}) => url.startsWith('https://external-api.kalshi.com/trade-api/v2/markets')
    && !init.method && !init.body && init.cache === 'no-store' && !init.headers?.Authorization))
  assert.deepEqual(page.snapshots.map(r=>r.series), ['KXBTC15M','KXETH15M','KXSOL15M','KXXRP15M'])
  for (const {series,market:m,fetched_at} of page.snapshots) {
    assert.ok(m.ticker.startsWith(series+'-'))
    assert.equal(fetched_at, page.fetched_at)
    assert.equal(m.quote_source, 'orderbook_fp')
    assert.equal(m.source_quote_time, null)
    assert.deepEqual([m.yes_bid,m.yes_ask,m.no_bid,m.no_ask,m.spread,m.yes_bid_size,m.yes_ask_size],
      ['0.4812','0.4900','0.5100','0.5188','0.0088','7.00','3.25'])
  }
  await assert.rejects(featuredSnapshot('KXFAKE15M'))
  assert.equal(f.requests.length, 12)
})

test('assembly time never replaces the age of a coalesced book', async t => {
  const f = fixture(t, 25)
  const first = await featuredSnapshot(featuredSeries[0])
  f.move(800)
  const page = await featured(response())
  assert.equal(page.fetched_at, iso(Date.now()))
  assert.equal(page.snapshots[0].fetched_at, first.fetched_at)
  assert.equal(page.snapshots[1].fetched_at, page.fetched_at)
  assert.notEqual(first.fetched_at, page.fetched_at)
})

test('featured refuses missing, stale, inconsistent and crossed depth without falling back to list prices', async t => {
  const f = fixture(t, 21)
  const [a,b,c,d] = featuredSeries
  const good = f.book
  f.book = ticker => {
    if (ticker===a) throw Error('private upstream details')
    if (ticker===b) return {orderbook_fp:{yes_dollars:[],no_dollars:[['0.41','1']]}}
    if (ticker===c) return {orderbook_fp:{yes_dollars:[['0.6','1']],no_dollars:[['0.5','2']]}}
    return good()
  }
  const res = response()
  const page = await featured(res)
  assert.equal(res.code, 200)
  assert.ok(page.snapshots.slice(0,3).every(s => !s.market))
  assert.ok(page.snapshots[0].error && page.snapshots[2].error)
  assert.equal(page.snapshots[1].error, undefined) // empty book, retry without outage backoff
  assert.equal(page.snapshots[3].series,d)
  assert.equal(page.snapshots[3].market.yes_ask,'0.4900')
  assert.doesNotMatch(JSON.stringify(page), /private upstream/)
  f.move(2000)
  f.book = good
  f.headers = () => ({age:'1',date:new Date(Date.now()).toUTCString()})
  assert.ok((await featured(res)).snapshots.every(s => !s.market && s.error))
  assert.equal(res.code, 502)
  f.headers = () => ({date:new Date(Date.now()-5000).toUTCString()})
  assert.equal((await featuredSnapshot(a)).market, null)
  f.headers = () => ({date:new Date(Date.now()).toUTCString()})
  for (const bad of [{ticker:'UNRELATED',...good()}, {orderbook_fp:{...good().orderbook_fp,yes_dollars:[['0.5','0']]}}]) {
    f.book = () => bad
    assert.equal((await featuredSnapshot(a)).market, null)
  }
  f.book = good
  for (const change of [{status:'paused'},{floor_strike:9999},{rules_primary:'Changed rules'},{result:'yes'}]) {
    f.detail = m => ({...m,...change})
    assert.equal((await featuredSnapshot(a)).market, null)
  }
})

test('a rollover discards the previous book, retries empty discovery, and drops late responses', async t => {
  const f = fixture(t, 22)
  const id = featuredSeries[0]
  f.move(896900)
  assert.equal((await featuredSnapshot(id)).market.floor_strike,122)
  f.move(100)
  const list = f.list
  f.list = () => ({markets:[],cursor:''})
  assert.equal((await featuredSnapshot(id)).market, null)
  f.move(2000)
  f.list = list
  assert.equal((await featuredSnapshot(id)).market.floor_strike,123)
  f.move(2000)
  const detail = f.detail
  f.detail = m => { f.move(5000); return detail(m) }
  assert.equal((await featuredSnapshot(id)).market, null)
})

test('market route protects featured GETs even for consenting clients and never exposes session data', async t => {
  const previous = process.env
  t.after(() => { process.env = previous })
  process.env = {...previous, NODE_ENV:'production', KALSHI_CLIENT_MARKETS:'true',
    BOI_AUTH_URL:'https://test-project.supabase.co', BOI_AUTH_PUBLISHABLE_KEY:'fixture',
    BOI_MEMBER_GATE:randomBytes(32).toString('base64url')}
  const bundle = await build({entryPoints:[fileURLToPath(new URL('./api/markets.ts', import.meta.url))],
    bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'})
  const {default:handler} = await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64'))
  let role = 'client', marketReads = 0
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('/rpc/boi_member')) return Response.json({id:'fixture',role,status:'active',feeVersion:1,acceptedVersion:1})
    marketReads++
    return Response.json({markets:[],cursor:''})
  })
  const res = response()
  const req = {method:'GET',query:{view:'quarter',series:'featured'},headers:{}}
  await handler(req,res)
  assert.equal(res.code, 401)
  req.headers.cookie = '__Host-boi_access=fixture'
  await handler(req,res)
  assert.equal(res.code, 403)
  assert.equal(marketReads, 0)
  const study = {method:'POST',query:{view:'matched',city:'chi'},headers:{
    host:'betting.bridgebox.ai',origin:'https://betting.bridgebox.ai',
  }}
  await handler(study,res)
  assert.equal(res.code,401)
  study.headers.cookie = req.headers.cookie
  await handler(study,res)
  assert.equal(res.code,403)
  assert.equal(marketReads,0)
  role = 'owner'
  const data = await handler(req,res)
  assert.equal(res.code, 200)
  assert.match(res['Cache-Control'], /private, no-store/)
  assert.equal(marketReads, 4)
  assert.equal(data.snapshots.length,4)
  assert.doesNotMatch(JSON.stringify(data), /fixture/)
})

test('one-sided books near rollover keep polling without serving stale list prices', async t => {
  const f = fixture(t, 26)
  f.book = () => ({orderbook_fp:{yes_dollars:[],no_dollars:[['0.09','8']]}})
  const res = response()
  const page = await featured(res)
  assert.equal(res.code,200)
  assert.ok(page.snapshots.every(s => !s.market && !s.error))
})
