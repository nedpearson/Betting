import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateBtcContract } from './api/_eval.ts'
import { rangesAt, selectContract, spotHistory } from './scripts/btc-history.mjs'
import { btcDiagnostics, minuteSources } from './scripts/btc-evidence.mjs'

const range = {
  ticker: 'near', strike_type: 'between', floor_strike: 45800, cap_strike: 45899.99,
  created_time: '2025-12-30T00:00:00Z', open_time: '2025-12-31T00:00:00Z',
}
const asOf = Date.parse('2026-01-01T00:00:00Z') / 1000

test('BTC diffusion, fees, qualification and sizing match the live scanner before extraction', () => {
  for (const [strike, probability, edge] of [
    [range, '0.402', '0.145'],
    [{strike_type: 'greater', floor_strike: 45800}, '0.719', '0.462'],
    [{strike_type: 'less', cap_strike: 45899.99}, '0.683', '0.426'],
  ]) {
    const result = evaluateBtcContract(strike, 45855, 0, 300000, 0.2)
    assert.equal(result.pPoint.toFixed(3), probability)
    assert.equal(result.edge.toFixed(3), edge)
    assert.equal(result.recommendedContracts, 25)
    assert.equal(result.takerFee, 0.012)
    assert.equal(result.isStrong, true)
  }
  assert.equal(evaluateBtcContract(range, 45855, 0, 300000, 0.35).recommendedContracts, 0)
})

test('spot excludes the forming Coinbase candle and requires a full hour of past data', () => {
  const bars = new Map()
  for (let t = asOf - 3600; t < asOf; t += 300) bars.set(t, [t, 45000, 46000, 45800, 45855])
  bars.set(asOf, [asOf, 40000, 52000, 51000, 41000])
  assert.equal(spotHistory(bars, asOf).spot, 45855)
  assert.equal(spotHistory(bars, asOf).high, 46000)
  bars.delete(asOf - 300)
  assert.equal(spotHistory(bars, asOf), null)
})

test('uses only open ranges and exact-time quotes, independent of outcomes and final quotes', () => {
  const far = {...range, ticker: 'far', floor_strike: 45900, cap_strike: 45999.99}
  const late = {...range, ticker: 'late', open_time: '2026-01-01T00:01:00Z'}
  const ranges = rangesAt([far, late, range], 45855, asOf)
  assert.deepEqual(ranges, [range, far])
  const quote = (ticker, ask, end = asOf) => ({
    market_ticker: ticker, candlesticks: [{
      end_period_ts: end, yes_ask: {close_dollars: ask}, yes_bid: {close_dollars: 0.01},
    }],
  })
  const pick = (markets, quotes) => selectContract(markets, quotes, 45855, asOf, asOf + 300)
  const quotes = [quote('near', 0.2), quote('far', 0.03)]
  const chosen = pick(ranges, quotes)
  assert.equal(chosen.m.ticker, 'far')
  assert.equal(chosen.yesAsk, 0.03)
  const revised = pick(ranges.map(m => ({...m, result: 'yes', yes_ask_dollars: '1'})), quotes)
  assert.equal(revised.m.ticker, chosen.m.ticker)
  assert.deepEqual(revised.model, chosen.model)
  const noTrade = pick(ranges, [quote('near', 0.35), quote('far', 0.03, asOf + 60)])
  assert.equal(noTrade.m.ticker, 'near')
  assert.equal(noTrade.model.recommendedContracts, 0)
  assert.equal(pick(ranges, [quote('near', 0.2, asOf - 60)]), undefined)
})

function minuteFixtures() {
  const cb = []
  const bs = {data: {ohlc: []}}
  for (let i = 60; i > 0; --i) {
    const start = asOf - i*60
    cb.push([start,45800,45899,45855,45855,1])
    bs.data.ohlc.push({timestamp: String(start), close: '45856', volume: '1'})
  }
  return {cb, bs, params: {asOf, spot: 45855, floor: 45800, cap: 45899.99}}
}

test('cross-venue diagnostics compare actual completed minutes and ignore future prints', () => {
  const {cb, bs, params} = minuteFixtures()
  const evidence = btcDiagnostics(params, cb, bs)
  assert.match(evidence[0], /Opposite sides of a bracket boundary: no/)
  assert.match(evidence[3], /at most 0\.5x/)
  cb.push([asOf, 1000, 80000, 45855, 70000, 10])
  bs.data.ohlc.push({timestamp: String(asOf), close: '70000', volume: '5'})
  assert.deepEqual(btcDiagnostics(params, cb.reverse(), bs), evidence)
  const [cbUrl, bsUrl] = minuteSources(asOf).map(s => new URL(s))
  assert.equal(Date.parse(cbUrl.searchParams.get('end')), (asOf - 60) * 1000)
  assert.equal(Number(bsUrl.searchParams.get('end')), asOf - 60)
})

test('boundary and volatility checks use both sides of the thresholds', () => {
  const {cb, bs, params} = minuteFixtures()
  cb[0][3] = 44000
  for (const outside of ['45799.99','45900.00']) {
    bs.data.ohlc.at(-1).close = outside
    const evidence = btcDiagnostics(params, cb, bs)
    assert.match(evidence[0], /Opposite sides of a bracket boundary: yes/)
    assert.match(evidence[3], /at least 2x/)
  }
  bs.data.ohlc.at(-1).close = '45800'
  assert.match(btcDiagnostics(params, cb, bs)[0], /Opposite sides of a bracket boundary: no/)
})

test('incomplete minute histories and stale Bitstamp quotes cannot stand in for observed prices', () => {
  const {cb, bs, params} = minuteFixtures()
  assert.throws(() => btcDiagnostics(params, cb.slice(1), bs), /Coinbase/)
  assert.throws(() => btcDiagnostics({...params, spot: 45800}, cb, bs), /Coinbase/)
  bs.data.ohlc.at(-1).volume = '0'
  assert.throws(() => btcDiagnostics(params, cb, bs), /Bitstamp/)
})
