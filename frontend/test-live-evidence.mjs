import { test } from 'node:test'
import assert from 'node:assert/strict'
import { OPEN_METEO_MODELS } from './src/weatherOdds.ts'
import { eventPlan, iso, ladder, resolution, seal, snapshot, stationDay, summary, verify, windows } from './scripts/live-evidence.mjs'

const now = Date.parse('2026-12-20T03:20:00Z')
const plan = eventPlan('chi',now)
const window = windows([],now,'17 3 * * *')[0]
function fixture() {
  const markets = [44,45,47,49,51,52].map((v,i) => {
    const strike_type = i===0 ? 'less' : i===5 ? 'greater' : 'between'
    const suffix = i===0 ? 'T45' : i===5 ? 'T52' : 'B'+(v+0.5)
    const term = i===0 ? 'less than 45' : i===5 ? 'greater than 52' : 'between '+v+'-'+(v+1)
    return {ticker:plan.event+'-'+suffix,market_type:'binary',event_ticker:plan.event,status:'active',
      strike_type,floor_strike:i===0?null:v,cap_strike:i===5?null:v+1,
      open_time:iso(now-86400000),close_time:iso(plan.day.end-60000),
      rules_primary:'If the maximum temperature recorded at Chicago (CLIMDW) for Dec 20, 2026, is '+term+
        '° fahrenheit according to The Weather Company, then the market resolves to Yes.'}
  })
  const books = new Map(markets.map(m=>[m.ticker,{observedAt:iso(now),yes:{ask:0.39,size:2},no:{ask:0.62,size:1}}]))
  const time = Array.from({length:24},(_,i)=>iso(plan.day.start+i*3600000).slice(0,16))
  const openMeteo = {utc_offset_seconds:0,hourly:{time},hourly_units:{}}
  for (const id of OPEN_METEO_MODELS) {
    openMeteo.hourly['temperature_2m_'+id] = time.map(()=>46)
    openMeteo.hourly_units['temperature_2m_'+id] = '°F'
  }
  const nwsHourly = {properties:{updateTime:iso(now-60000),periods:time.map(t=>({
    startTime:t+':00Z',temperatureUnit:'F',temperature:46}))}}
  const inputs = {openMeteo,nwsHourly}
  const observe = () => snapshot(plan,window,{markets},books,inputs,now)
  const final = () => ({markets:markets.map((m,i)=>({...m,status:'finalized',expiration_value:'46.00',
    result:i===1?'yes':'no',settlement_ts:iso(plan.day.end+1000)}))})
  return {markets,books,inputs,observe,final}
}

test('scheduled, missed and pilot windows are disjoint and never retried',()=>{
  const rows = [{key:window.key,startedAt:iso(now)}]
  assert.deepEqual(windows(rows,now,'17 3 * * *'),[])
  assert.equal(windows(rows,now,'pilot')[0].slot,'pilot')
  assert.equal(windows(rows,now+14*3600000,'17 16 * * *')[0].missed,true)
  assert.throws(()=>windows(rows,now-1000,'pilot'))
  assert.throws(()=>windows(rows,now,'backdate'))
})

test('six outcomes cover one full climate day, immutable dates and exact station/strikes',()=>{
  const {markets,observe} = fixture()
  const record = observe()
  assert.equal(record.event,'KXHIGHCHI-26DEC20')
  assert.equal(iso(record.day.start),'2026-12-20T06:00:00.000Z')
  assert.equal(record.distribution.length,6)
  assert.equal(record.forecast_inputs.open_meteo_vintage_status,'unverified')
  assert.ok(Math.abs(record.distribution.reduce((s,c)=>s+c.yes,0)-1)<1e-8)
  assert.ok(Math.abs(record.distribution[1].book.yesMid-.385)<1e-9)
  assert.throws(()=>ladder(plan,{markets,cursor:'more'}))
  for (const change of [{ticker:markets[0].ticker},{rules_primary:markets[1].rules_primary.replace('MDW','ORD')},
    {status:'finalized'},{result:'yes'},{open_time:iso(now+1)},{close_time:iso(now-1)},{cap_strike:47}]) {
    const f = fixture()
    Object.assign(f.markets[1],change)
    assert.throws(f.observe)
  }
})

test('missing ensemble, future issuance and stale book cannot enter matched scores',()=>{
  const f = fixture()
  f.books.get(f.markets[1].ticker).observedAt = iso(now-6000)
  assert.equal(f.observe().distribution[1].book,null)
  f.inputs.nwsHourly.properties.updateTime = iso(now+1)
  assert.throws(f.observe)
  f.inputs.nwsHourly.properties.updateTime = iso(now)
  f.inputs.openMeteo.utc_offset_seconds = 3600
  assert.throws(f.observe)
})

test('settlement is all-final, post-close, same terms, consistent and unambiguous',()=>{
  const f = fixture(), original = f.observe(), after = plan.day.end+2000
  assert.equal(resolution(original,{markets:f.markets},after),null)
  assert.equal(resolution(original,f.final(),after).winner,plan.event+'-B45.5')
  assert.throws(()=>resolution(original,f.final(),plan.day.end))
  for (const change of [{result:'no'},{expiration_value:'47'},{settlement_ts:iso(now)},
    {rules_secondary:'revised terms'},{expiration_value:'46.5'}]) {
    const final = f.final()
    Object.assign(final.markets[1],change)
    assert.throws(()=>resolution(original,final,after))
  }
})

function pairedBatches() {
  const f = fixture(), original = f.observe(), startedAt = iso(now), read = plan.day.end + 3000
  const first = {...window,startedAt,finishedAt:startedAt,forecasts:[original],results:[],version:'v1'}
  const result = {...resolution(original,f.final(),read),id:window.key+'/chi',receipt:{received:iso(read)}}
  const second = {...windows([],read,'pilot')[0],startedAt:iso(read),finishedAt:iso(read),forecasts:[],results:[result]}
  return {first,second}
}

test('chain rejects edits, reordering and duplicate windows, scores only complete pairs',()=>{
  const pair = pairedBatches(), first = seal([],pair.first), second = seal([first],pair.second)
  assert.equal(summary([first]).pending.length,1)
  const report = summary([first,second])
  assert.equal(report.actionable,false)
  assert.equal(report.groups['v1/3UTC/chi'].paired,1)
  assert.throws(()=>verify([second,first]))
  assert.throws(()=>verify([first,seal([first],pair.first)]))
  pair.first.forecasts[0].distribution[0].book = null
  assert.throws(()=>verify([first,second]))
  const edited = seal([],pair.first)
  const replacement = seal([edited],pair.second)
  const group = summary([edited,replacement]).groups['v1/3UTC/chi']
  assert.equal(group.paired,0)
  assert.equal(group.modelBrier,null)
})

test('validly chained malformed forecasts cannot enter scores',()=>{
  for (const edit of [
    r=>r.contracts.pop(),r=>r.contracts[1].lower--,r=>r.contracts[1]=r.contracts[0],
    r=>r.distribution.pop(),r=>r.distribution[1].ticker=r.distribution[0].ticker,
    r=>r.distribution[1].yes=-1,r=>r.distribution[1].yes+=0.01,
    r=>r.distribution[1].book.yesMid=0.9,r=>r.distribution[1].book.observedAt=iso(now+1),
    r=>r.asOf=iso(now+1),r=>r.station='KORD'
  ]) {
    const {first} = pairedBatches()
    edit(first.forecasts[0])
    assert.throws(()=>summary([seal([],first)]))
  }
  const {first} = pairedBatches()
  first.forecasts.push(first.forecasts[0])
  assert.throws(()=>summary([seal([],first)]),/Duplicate/)
})

test('validly chained duplicate, premature, orphan and mislabeled results are rejected',()=>{
  for (const edit of [
    a=>a.push(a[0]),a=>a[0].id='unknown',a=>a[0].winner='unknown',
    a=>a[0].winner=plan.event+'-B47.5',a=>a[0].high=47,a=>a[0].high=45.5,
    a=>a[0].settledAt=iso(now),a=>a[0].receipt.received=iso(plan.day.end+4000),
  ]) {
    const {first,second} = pairedBatches()
    edit(second.results)
    const record = seal([],first)
    assert.throws(()=>summary([record,seal([record],second)]))
  }
  const {first,second} = pairedBatches()
  first.results=second.results
  assert.throws(()=>summary([seal([],first)]),/Unknown or duplicate resolution/)
})

const station = 'https://api.weather.gov/stations/KMDW'
const cursor = station+'/observations?cursor=YWJj%3D'
function pages(list) {
  let index = 0
  return async url => {
    const [minutes,next,source=station] = list[index++]
    const features = minutes.map(min=>({properties:{station:source,timestamp:iso(plan.day.start+60000*min)}}))
    return {body:{features,pagination:{next}},receipt:{url,received:iso(plan.day.start+4*3600000),sha256:'page'+index}}
  }
}

test('NWS cursor may lead entirely to the prior day, retaining source receipts only', async()=>{
  const result = await stationDay(plan,pages([[[9,4],cursor],[[-1,-6,-11],cursor]]))
  assert.equal(result.body.features.length,2)
  assert.equal(result.receipts[1].url,cursor)
  assert.deepEqual(result.receipts.map(r=>r.sha256),['page1','page2'])
  const inclusive = await stationDay(plan,pages([[[21,15],cursor],[[10,5,0],cursor]]))
  assert.equal(inclusive.body.features.length,5)
  assert.equal(inclusive.receipts.length,2)
})

test('NWS pagination rejects unsafe links, invalid ordering, duplicates, missing coverage and excessive pages', async()=>{
  for (const target of [cursor.replace('https:','http:'), cursor.replace('KMDW','KORD'),
    cursor.replace('api.weather.gov','example.com'),cursor+'&other=x',cursor+'#more',cursor+'%26field']) {
    await assert.rejects(stationDay(plan,pages([[[10],target]])),/NWS/)
  }
  for (const list of [
    [[[15,10],cursor],[[10,0]]], [[[10,15]]], [[[241,180]]], [[[200,5]]], [[[100]]],
    [[[10],cursor],[[]]], [[[10],cursor],[[5],cursor]], [[[10],null,station+'2']],
    [[[15],cursor],[[10],cursor+'b'],[[5],cursor+'c']],
  ]) await assert.rejects(stationDay(plan,pages(list)),/NWS/)
})

test('NWS preserves literal plus signs in opaque cursor values', async()=>{
  const result=await stationDay(plan,pages([[[10],station+'/observations?cursor=a+b%3D'],[[0]]]))
  assert.equal(result.receipts[1].url,station+'/observations?cursor=a%2Bb%3D')
})

test('retry only one timed out station GET and never fill a genuine gap', async () => {
  let attempts = 0
  const timeout = () => { attempts++; throw new DOMException('slow', 'TimeoutError') }
  const read = pages([[[10,0]]])
  const day = await stationDay(plan, url => attempts === 0 ? timeout() : read(url))
  assert.equal(day.receipts.length,1)
  assert.equal(day.body.features.length,2)
  attempts = 0
  await assert.rejects(stationDay(plan,timeout),/slow/)
  assert.equal(attempts,2)
  attempts = 0
  await assert.rejects(stationDay(plan,()=>{attempts++;throw Error('HTTP 403')}),/HTTP 403/)
  assert.equal(attempts,1)
  await assert.rejects(stationDay(plan,pages([[[200,60,10]]])),/Gap in NWS observations at KMDW from .* to /)
})
