import assert from 'node:assert/strict'
import test from 'node:test'
import {btcMinuteFeatures, btcRawProbability, evaluateBtcContract, evaluateBtcProbability} from './api/_eval.ts'
import {modelRow} from './scripts/btc-model-rows.mjs'

const cutoff = Date.parse('2026-01-01T00:00:00Z')
const close = cutoff + 300000
const range = {floor:45800, cap:45899.99, minutes:5}
const market = {
  ticker:'KXBTC-TEST', strike_type:'between', floor_strike:range.floor, cap_strike:range.cap,
  open_time:new Date(cutoff - 3600000).toISOString(), close_time:new Date(close).toISOString(),
  rules_primary:'Average of the sixty seconds of the Bitcoin Real-Time Index (BRTI)',
}
function candles() {
  return Array.from({length:60}, (_, i) => [cutoff/1000 - 3600 + 60*i, 45000, 46000, 45855, 45855, 1])
}

test('realized and normalized exponential variance use the last 60 completed minutes only', () => {
  const bars = candles()
  bars[59][4] = 45900
  const sq = Math.log(45900/45855)**2
  const weights = Array.from({length:60},(_, i) => 2**(-i/15)).reduce((a,b) => a+b)
  const f = btcMinuteFeatures(bars, cutoff)
  assert.equal(f.spot, 45900)
  assert.ok(Math.abs(f.realizedVariance - 24*sq) < 1e-14)
  assert.ok(Math.abs(f.ewmaVariance - 1440*sq/weights) < 1e-14)
  bars.push([cutoff/1000, 45000, 90000, 45900, 80000, 200])
  assert.deepEqual(btcMinuteFeatures(bars.reverse(), cutoff + 59000), f)
})

test('invalid or stale candles cannot silently select the fixed volatility prior', () => {
  const bars = candles()
  assert.equal(btcMinuteFeatures(bars.slice(1), cutoff), null)
  assert.equal(btcMinuteFeatures(bars, cutoff + 60000), null)
  assert.equal(btcMinuteFeatures([...bars, bars[0]], cutoff), null)
  for (const [index,value] of [[1,46001],[2,45000],[3,NaN],[4,0],[5,0]]) {
    const bad = candles()
    bad[10][index] = value
    assert.equal(btcMinuteFeatures(bad, cutoff), null)
  }
})

test('raw range probability includes prior shrinkage, final-minute averaging and tail caps', () => {
  const f = {...range, spot:45855, realizedVariance:0.03**2, ewmaVariance:0.04**2}
  // Independent normal-CDF calculation, equal variance weights, 4 1/3 effective minutes.
  assert.ok(Math.abs(btcRawProbability(f) - 0.42671564189315125) < 2e-7)
  assert.equal(btcRawProbability({...f, floor:30000, cap:60000}), 0.99)
  assert.equal(btcRawProbability({...f, floor:30000, cap:30050}), 0.01)
  for (const invalid of [{minutes:0.9},{minutes:61},{cap:f.floor},{floor:0},{spot:NaN},
    {realizedVariance:-1},{ewmaVariance:Infinity}]) assert.equal(btcRawProbability({...f,...invalid}), null)
})

test('the same pre-cutoff inputs reproduce raw probabilities regardless of prices or settlement', () => {
  const row = {ticker:market.ticker, asOf:new Date(cutoff).toISOString(), close:market.close_time,
    sources:[], yesAsk:0.21, yesBid:0.19, outcome:1}
  const a = modelRow(row, market, candles())
  const b = modelRow({...row, yesBid:0.7, yesAsk:0.8, outcome:0}, {...market, result:'no'}, candles())
  assert.equal(a.raw, b.raw)
  assert.deepEqual(a.features,{...range, spot:45855, realizedVariance:0, ewmaVariance:0})
  assert.equal(btcRawProbability(a.features), a.raw)
  assert.throws(() => modelRow(row, {...market, rules_primary:'Different benchmark'}, candles()))
})

test('legacy eligibility, edge, fees and sizing are identical for a supplied probability', () => {
  for (const ask of [0.01,0.2,0.35,0.99]) {
    const old = evaluateBtcContract(market,45855,cutoff,close,ask)
    assert.deepEqual(evaluateBtcProbability(old.pPoint,ask), old)
  }
  assert.equal(evaluateBtcProbability(0.40249,0.20).recommendedContracts,25)
  assert.equal(evaluateBtcProbability(0.40249,0.35).recommendedContracts,0)
})
