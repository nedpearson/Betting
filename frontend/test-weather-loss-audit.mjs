import assert from 'node:assert/strict'
import test from 'node:test'
import sample from './scripts/sample/model-inputs.json' with {type: 'json'}
import { weatherLossAudit } from './scripts/weather-loss-audit.mjs'

const [ny, chi] = sample.weather

test('historical single-bracket screen scores matching forecasts and separates model error from costs', () => {
  const report = weatherLossAudit(sample.weather)
  assert.equal(report.promotionAllowed, false)
  assert.deepEqual([report.stationDays, report.decisionDates, report.differentCloseTimes], [156,39,144])
  const { market, prior, revised } = report
  assert.equal(market.paper, null)
  assert.deepEqual([market.brier, prior.brier, revised.brier], [.2400383, .34970972, .33750665])
  assert.ok(prior.calibrationError > market.calibrationError && revised.calibrationError > market.calibrationError)
  assert.deepEqual([prior.paper.trades, prior.paper.wins, prior.paper.meanWinProbability, prior.paper.meanBreakEven],
    [46,21,.72387143,.55347826])
  assert.deepEqual([prior.paper.expectedNetUsd, prior.paper.netBeforeCostsUsd, prior.paper.feesUsd,
    prior.paper.slippageUsd, prior.paper.netUsd], [7.83808561,-3.31,.92,.23,-4.46])
  assert.deepEqual([revised.paper.trades,revised.paper.wins,revised.paper.netUsd], [59,25,-3.925])
  assert.ok(!JSON.stringify(report).includes(ny.ticker))
})

test('neither settlement nor a paper win promotes the archived forecast', () => {
  const win = weatherLossAudit([ny])
  const loss = weatherLossAudit([{...ny, high:60, outcome:1}])
  assert.equal(win.promotionAllowed, false)
  assert.equal(win.prior.paper.netUsd, .475) // NO ask .50, fee .02 and slippage .005
  assert.equal(loss.prior.paper.netUsd, -.525)
  assert.equal(win.prior.paper.expectedNetUsd, loss.prior.paper.expectedNetUsd)
  assert.equal(win.prior.exploratory95, null)
  assert.equal(weatherLossAudit([chi]).revised.paper.netUsd, null)
  assert.equal(weatherLossAudit([{...ny, yesAsk:.54}]).prior.paper.trades, 0)
})

test('reject duplicate station days, invalid labels, mismatched clocks and malformed prices', () => {
  assert.throws(() => weatherLossAudit([]), /Missing weather sample/)
  assert.throws(() => weatherLossAudit([ny,ny]), /Duplicate station day/)
  assert.throws(() => weatherLossAudit([ny,{...ny,ticker:ny.ticker.replace('B60.5','B62.5')}]), /Duplicate station day/)
  assert.throws(() => weatherLossAudit([{...ny,outcome:1}]), /settlement mismatch/)
  assert.throws(() => weatherLossAudit([{...ny,settledAt:ny.asOf}]), /Invalid settlement/)
  assert.throws(() => weatherLossAudit([{...ny,close:'2026-11-01T23:00:00Z'}]), /Unknown archived close/)
  assert.throws(() => weatherLossAudit([{...ny,yesAsk:'0.51'}]), /Invalid historical price/)
  assert.throws(() => weatherLossAudit([{...ny,features:{...ny.features,run:ny.close}}]), /Invalid weather cutoff/)
})

test('requiring a modeled favorite still loses after costs on both historical samples',()=>{
  const report=weatherLossAudit(sample.weather)
  const {prior,revised}=report.favoriteOnly
  assert.deepEqual([prior.trades,prior.wins,prior.netUsd],[45,21,-4.095])
  assert.deepEqual([revised.trades,revised.wins,revised.netUsd],[52,23,-3.47])
  for (const result of [prior,revised]) {
    assert.ok(result.meanWinProbability > result.meanBreakEven)
    assert.ok(result.winRate < result.meanBreakEven)
    assert.ok(result.netBeforeCostsUsd < 0)
  }
  assert.equal(report.promotionAllowed,false)
})
