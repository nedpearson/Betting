import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { CITIES, climateDay } from './src/weatherOdds.ts'

const resolver = registerHooks({resolve(s,c,next) {
  return next(s === '../src/weatherOdds.js' ? '../src/weatherOdds.ts' : s, c)
}})
const {metarCheck} = await import('./api/_metarCheck.ts').finally(() => resolver.deregister())
const city = CITIES.nyc
const day = climateDay('KXHIGHNY-26DEC20',city)
const at = minutes => day.start + minutes*60000
function sample(minute, temp = 6.1) {
  const stamp = new Date(at(minute)).toISOString().slice(8,16).replace(/[:T]/g,'')
  const group = (temp < 0 ? '1' : '0') + String(Math.round(Math.abs(temp)*10)).padStart(3,'0')
  return {icaoId:'KNYC',obsTime:at(minute)/1000,receiptTime:new Date(at(minute+3)).toISOString(),
    qcField:6,temp,metarType:'METAR',rawOb:'METAR KNYC '+stamp+'Z AUTO CLR 06/M03 A2992 RMK AO2 T'+group+'1033'}
}
test('public hourly check sorts observations, uses Celsius tenths and excludes the previous climate day',async t=>{
  const special = {...sample(120,7),metarType:'SPECI',rawOb:'SPECI KNYC 200700Z AUTO CLR 07/M01 A2991 RMK AO2'}
  const request = t.mock.method(globalThis,'fetch',async()=>Response.json([sample(170),sample(-10,30),special,sample(52,-1.1)]))
  assert.deepEqual(await metarCheck(city,day,at(180)),{station:'KNYC',latest:at(170),high:44.6,count:3})
  const [url,init] = request.mock.calls[0].arguments
  assert.equal(url,'https://aviationweather.gov/api/data/metar?ids=KNYC&format=json&hours=24')
  assert.equal(init.credentials,'omit')
  assert.equal(init.redirect,'error')
  assert.equal(init.cache,'no-store')
  assert.equal(init.headers.Authorization,undefined)
  assert.ok(init.signal instanceof AbortSignal)
})
test('rejects incomplete timelines, bad identity, invalid temperatures and future or late receipts',async t=>{
  let rows
  t.mock.method(globalThis,'fetch',async()=>Response.json(rows))
  const early=sample(40),last=sample(130)
  for (rows of [[],{},[sample(-10)],[sample(100)],[early,sample(131)],[early,sample(90)],[early,last,last],
    ...[{icaoId:'KMDW'},{obsTime:at(130)},{temp:null},{temp:50},{temp:'6.1'},{qcField:-1},{receiptTime:'bad'},
      {receiptTime:new Date(at(181)).toISOString()},{receiptTime:new Date(at(125)).toISOString()},
      {rawOb:last.rawOb.replace('KNYC','KMIA')},{rawOb:last.rawOb.replace('0710Z','0711Z')},sample(181)]
      .map(patch=>[early,{...last,...patch}])]) {
    assert.equal(await metarCheck(city,day,at(180)),null,JSON.stringify(rows))
  }
})
test('station and climate-day mismatches never send a request',async t=>{
  const request=t.mock.method(globalThis,'fetch',async()=>{throw Error()})
  for(const other of [{...city,station:'KMDW'},{...city,key:'invalid'},CITIES.chi])
    assert.equal(await metarCheck(other,day,at(180)),null)
  for(const now of [day.start-1,day.end,NaN]) assert.equal(await metarCheck(city,day,now),null)
  assert.equal(request.mock.callCount(),0)
})
test('an unavailable source has no fallback',async t=>{
  const request=t.mock.method(globalThis,'fetch',async()=>new Response('Unavailable',{status:503}))
  assert.equal(await metarCheck(city,day,at(180)),null)
  assert.equal(request.mock.callCount(),1)
})
