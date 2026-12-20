import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { checkWeather, economics, prospective, simulate, summarize, validate } from './scripts/quant-validation.mjs'
import { rollingForecast } from './scripts/model-backtest.mjs'

const {weather:[weather]} = JSON.parse(await readFile(new URL('./scripts/sample/model-inputs.json',import.meta.url),'utf8'))

test('range, settlement, repeated source and missing numerical forecast are rejected',()=>{
  checkWeather(weather)
  assert.throws(()=>checkWeather({...weather,ticker:weather.ticker+'1'}),/strike/)
  assert.throws(()=>checkWeather({...weather,outcome:1-weather.outcome}),/settlement/)
  for (const alter of [m=>{m[0].id=m[1].id},m=>{m[1].max=null}]) {
    const copy = structuredClone(weather)
    alter(copy.features.models)
    assert.throws(()=>checkWeather(copy),/sources/)
  }
})

test('a correction at or after the decision time cannot affect a rolling weather forecast',()=>{
  const e = {city:weather.features.city,settled:Date.parse(weather.asOf),error:7}
  const prior = rollingForecast(weather,[]).predictions.rolling
  assert.equal(rollingForecast(weather,[e,{...e,settled:e.settled+1000}]).predictions.rolling,prior)
  assert.notEqual(rollingForecast(weather,[{...e,settled:e.settled-1}]).predictions.rolling,prior)
})

test('NO uses complementary bid, rounded fee, assumed slippage and size check',()=>{
  const row = {sides:{raw:'no'},probs:{raw:0.25},yesAsk:0.39,yesBid:0.38,outcome:0,
    depth:{no:{ask:0.62,size:0.9}},available:'2026-01-01T00:00:00Z'}
  const trade = simulate(row,'raw')
  assert.equal(trade.price,0.62)
  assert.equal(trade.net,0.355)
  assert.equal(trade.fee,0.02)
  assert.equal(trade.supported,false)
  assert.equal(economics([trade]).expectedNetUsd,0.105)
  assert.equal(economics([trade]).profitFactor,null)
  row.depth.no.size = 1
  assert.equal(simulate(row,'raw').supported,true)
  row.depth.no.ask = 0.63
  assert.equal(simulate(row,'raw').supported,false)
  row.yesBid = 0.38555
  assert.throws(()=>simulate(row,'raw'),/precision/)
})

test('drawdown follows settlement order, grouping simultaneous changes',()=>{
  const t = (d,n)=>({available:'2026-01-0'+d+'T00:00:00Z',net:n,fee:0,cost:1,expected:0,win:Number(n>0)})
  assert.equal(economics([t(1,-0.5),t(3,0.5),t(2,-0.5)]).drawdownUsd,1)
  assert.equal(economics([t(1,-0.5),t(1,0.5)]).drawdownUsd,0)
  assert.equal(economics([]).netUsd,null)
})

test('reject incomplete or unanchored journal, duplicate events and missing comparison',()=>{
  assert.throws(()=>prospective('{}'),/Incomplete/)
  assert.throws(()=>prospective('{}\n'),/first lock/)
  const r = {domain:'btc',ticker:'KXBTC-26DEC1108-B46750',asOf:'2026-12-11T12:55:00Z'}
  assert.throws(()=>summarize([r,r]),/Duplicate/)
  assert.equal(summarize([]),null)
})

test('offline replay reproduces both weather cohorts and treats the audit control separately',async()=>{
  const report = await validate()
  const {original,extension,earlier,excludedBtc} = report.historical
  assert.deepEqual([original.weather.n,extension.weather.n,earlier.btc.n,excludedBtc],[44,112,163,4])
  for (const [group,expected] of [[original,[0.23798352,0.41036755,0.39413376,0.38633635,0.32918968,-2.66]],
    [extension,[0.24084554,0.32587986,0.31994002,0.31832356,0.29427938,-2]]]) {
    const {market,prior,sameRunPrior,raw,winner} = group.weather.models
    assert.deepEqual([market.brier,prior.brier,sameRunPrior.brier,raw.brier,winner.brier,raw.paper.netBeforeSlippageUsd],expected)
    assert.equal(market.paper,null)
    assert.equal(winner.displayedDepthSubset,null)
    assert.ok(winner.exploratory95.paperNetUsdPerEvent[0]<0 && winner.exploratory95.paperNetUsdPerEvent[1]>0)
    assert.ok(raw.exploratory95.brierDelta[0]>0)
  }
  assert.equal(report.actualNetUsd,null)
  assert.equal(report.prospective,null)
  assert.equal(report.promotionAllowed,false)
  assert.equal(report.decision,'NO QUALIFIED OPPORTUNITY')
  assert.deepEqual((await validate()).historical,report.historical)
})
