import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { weatherBrief } from './scripts/weather-brief.mjs'

const bundled = JSON.parse(readFileSync(new URL('./src/forwardSummary.json', import.meta.url), 'utf8'))

function fixture(overrides = {}) {
  return {
    version: 1,
    start: '2026-12-18T00:55:00.000Z',
    end: '2027-01-17T00:55:00.000Z',
    updated: '2026-12-31T04:00:06.662Z',
    weather: {
      recorded: 54,
      pending: 6,
      settled: 48,
      missed: 0,
      scores: {
        prior: { accuracy: 0.479167, brier: 0.314692, logLoss: 0.845999,
          paper: { trades: 17, wins: 10, net: 0.24, netWithHalfCentSlippage: 0.155 } },
        raw: { accuracy: 0.4375, brier: 0.352489, logLoss: 1.029388,
          paper: { trades: 11, wins: 5, net: -1.08, netWithHalfCentSlippage: -1.135 } },
        blend: { accuracy: 0.541667, brier: 0.23108, logLoss: 0.654652,
          paper: { trades: 32, wins: 12, net: -3.64, netWithHalfCentSlippage: -3.8 } },
        priorBlend: { accuracy: 0.645833, brier: 0.221827, logLoss: 0.636457,
          paper: { trades: 43, wins: 20, net: -0.74, netWithHalfCentSlippage: -0.955 } },
        market: { accuracy: 0.75, brier: 0.208633, logLoss: 0.605576, paper: null },
        rolling: { accuracy: 0.395833, brier: 0.284701, logLoss: 0.80035,
          paper: { trades: 24, wins: 6, net: -5.94, netWithHalfCentSlippage: -6.06 } },
      },
    },
    comparison: {
      start: '2026-12-18T02:55:00.000Z',
      weather: {
        recorded: 54, settled: 48, pending: 6, missed: 0,
        scores: {
          prior: { paper: { trades: 17, wins: 10, net: 0.24, netWithHalfCentSlippage: 0.155 } },
          raw: { paper: { trades: 11, wins: 5, net: -1.08, netWithHalfCentSlippage: -1.135 } },
          winner: { paper: { trades: 22, wins: 5, net: -6.24, netWithHalfCentSlippage: -6.35 } },
        },
      },
    },
    cities: { nyc: { ticker: 'KXHIGHNY-SECRET', balance: 12.34, MinuteTemp: 71 } },
    ...overrides,
  }
}

test('weather brief stays aggregate, dated, and labeled forward paper', () => {
  const brief = weatherBrief(fixture())
  const lines = brief.split('\n')
  assert.ok(lines.length >= 10 && lines.length <= 24)
  for (const line of lines) {
    if (/\d/.test(line)) assert.match(line, /^Forward paper /)
  }
  assert.match(brief, /Forward paper window: 2026-12-18T00:55:00.000Z to 2027-01-17T00:55:00.000Z/)
  assert.match(brief, /Forward paper summary updated: 2026-12-31T04:00:06.662Z/)
  assert.match(brief, /Forward paper weather sample: 54 recorded, 48 settled, 6 pending, 0 missed/)
  assert.match(brief, /Forward paper midpoint baseline: accuracy 0.75, Brier 0.208633/)
  assert.match(brief, /sample size 48 settled/)
  assert.match(brief, /Forward paper Current: 17 trades, 10 wins/)
  assert.match(brief, /\$0.155 after fees and 0.5¢ slippage/)
  assert.match(brief, /Forward paper matched Winner \+ value: 22 trades, 5 wins/)
  assert.doesNotMatch(brief, /KXHIGH|MinuteTemp|balance|ticker|nyc|mia|chi|lax|SECRET/i)
  assert.doesNotMatch(brief, /cities/)
})

test('bundled public snapshot still produces a totals-only forward paper brief', () => {
  const brief = weatherBrief(bundled)
  assert.match(brief, /Forward paper midpoint baseline/)
  assert.match(brief, /Forward paper weather sample:/)
  assert.match(brief, /Forward paper summary updated:/)
  assert.doesNotMatch(brief, /KXHIGH|MinuteTemp|balance/i)
  for (const line of brief.split('\n')) {
    if (/\d/.test(line)) assert.match(line, /^Forward paper /)
  }
})

test('missing dates, sample sizes or midpoint baseline are rejected', () => {
  assert.throws(() => weatherBrief({ ...fixture(), updated: undefined }), /dates/)
  assert.throws(() => weatherBrief(fixture({ weather: { ...fixture().weather, settled: undefined } })), /sample sizes/)
  const noMarket = fixture()
  delete noMarket.weather.scores.market
  assert.throws(() => weatherBrief(noMarket), /midpoint baseline/)
})
