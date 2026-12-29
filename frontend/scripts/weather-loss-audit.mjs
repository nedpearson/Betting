// Node 24, offline. Report aggregates only. No forecast registration or orders.
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { cityForTicker, climateDay, localDay } from '../src/weatherOdds.ts'
import { weatherEvent } from './model-backtest.mjs'
import { checkWeather, metrics, simulate } from './quant-validation.mjs'

const round = n => Number(n.toFixed(8))
const mean = (rows, fn) => rows.length ? round(rows.reduce((sum, r) => sum + fn(r), 0) / rows.length) : null

// Reconstruct the December 29 single-bracket screen independently of today's
// UI. Use only information available before settlement to select a side.
function historicalSide(p, bid, ask, favoriteOnly = false) {
  const midpoint = (bid + ask) / 2
  if (ask - bid > .03000001 || Math.abs(p - midpoint) >= .25 - 1e-10) return null
  function edge(chance, price) {
    const ticks = Math.round(price * 10000)
    const cents = Math.ceil(7 * ticks * (10000 - ticks) / 1e8)
    return round(chance - ticks / 10000 - cents / 100 - .005)
  }
  const yes = edge(p, ask), no = edge(1 - p, 1 - bid)
  // PR 63 challenger. Select the model favorite first and test that
  // side at its own ask. Do not switch back to a cheaper underdog.
  if (favoriteOnly) {
    if (p > .5) return midpoint > .1 && yes >= .03 ? 'yes' : null
    if (p < .5) return midpoint < .9 && no >= .03 ? 'no' : null
    return null
  }
  if (Math.max(yes, no) < .03) return null
  if (yes >= no) return midpoint <= .1 ? null : 'yes'
  return midpoint >= .9 ? null : 'no'
}

function score(rows, key) {
  const { brier, brierDelta, calibrationError, logLoss, exploratory95, paper } = metrics(rows, key, false)
  const summary = { brier, brierDelta, calibrationError, logLoss, exploratory95 }
  if (!paper) return { ...summary, paper: null }
  const selected = rows.filter(r => r.sides[key])
  const chance = (r, model) => r.sides[key] === 'yes' ? r.probs[model] : 1 - r.probs[model]
  return { ...summary, paper: {
    ...paper,
    wins: selected.filter(r => simulate(r, key).win).length,
    meanWinProbability: mean(selected, r => chance(r, key)),
    meanMidpointOnSelectedSide: mean(selected, r => chance(r, 'market')),
    meanBreakEven: mean(selected, r => simulate(r, key).cost),
    netBeforeCostsUsd: selected.length ? round(paper.netBeforeSlippageUsd + paper.feesUsd) : null,
    slippageUsd: round(.005 * selected.length),
  } }
}

export function weatherLossAudit(archive) {
  if (!Array.isArray(archive) || !archive.length) throw Error('Missing weather sample')
  const seen = new Set()
  let differentCloseTimes = 0
  const rows = archive.map(input => {
    const city = cityForTicker(input.ticker)
    const day = city && climateDay(input.ticker, city)
    const eventTicker = day && localDay(city, day.start).event
    if (!day || input.ticker.split('-').slice(0, 2).join('-') !== eventTicker ||
        !/^(B-?\d+\.5|T-?\d+)$/.test(input.ticker.slice(eventTicker.length + 1))) throw Error('Invalid station day')
    const event = city.station + '/' + day.date
    if (seen.has(event)) throw Error('Duplicate station day')
    seen.add(event)
    checkWeather(input)
    const { yesBid, yesAsk } = input
    if (![yesBid, yesAsk].every(x => Number.isFinite(x) && x === Math.round(x * 10000) / 10000))
      throw Error('Invalid historical price')
    const { asOf, close, settledAt, predictions: probs, outcome } = weatherEvent(input)
    if (Date.parse(close) === day.end + 3600000) differentCloseTimes++
    else if (Date.parse(close) !== day.end - 60000) throw Error('Unknown archived close time')
    return { yesBid, yesAsk, asOf, outcome, available: settledAt, probs, sides: {
      prior: historicalSide(probs.prior, yesBid, yesAsk),
      raw: historicalSide(probs.raw, yesBid, yesAsk),
    } }
  }).sort((a,b) => Date.parse(a.asOf) - Date.parse(b.asOf))
  const favoriteRows = rows.map(row => ({
    ...row, sides: {
      prior: historicalSide(row.probs.prior, row.yesBid, row.yesAsk, true),
      raw: historicalSide(row.probs.raw, row.yesBid, row.yesAsk, true),
    },
  }))
  return {
    status: 'RETROSPECTIVE ONLY', promotionAllowed: false,
    stationDays: seen.size, decisionDates: new Set(rows.map(r => r.asOf.slice(0,10))).size,
    firstDecision: rows[0].asOf, lastDecision: rows.at(-1).asOf,
    differentCloseTimes,
    scope: [
      'One preselected bracket per station day, one hour before the climate day. Archived public forecasts only. No live MinuteTemp, full ladder, account data or verified fills.',
      'Prior uses the 12 UTC cycle, revised uses 18 UTC and station calibration. Exact release times are unknown. differentCloseTimes counts historical listings closing one hour after the climate day instead of one minute before its end.',
      'Single-bracket day-ahead screen. At most 3¢ spread, under 25 points disagreement, no bet against a 90% favorite and at least 3¢ estimated net.',
      'Favorite-only replay applies the same screen to the side over 50%. Ties pass. This archive cannot simulate ranking across an entire live board.',
      'Paper trades use one contract at the side ask, a 7% quadratic fee rounded up to cents and 0.5¢ slippage. The midpoint is a forecast benchmark only.',
      'Lower Brier and log loss are better. Positive Brier deltas are worse than midpoint. Calibration error uses weighted absolute gaps in YES probability deciles.',
      'Exploratory intervals resample paired three-day blocks. Retrospective results cannot validate a live strategy.',
    ],
    market: score(rows, 'market'), prior: score(rows, 'prior'), revised: score(rows, 'raw'),
    favoriteOnly: {
      prior: score(favoriteRows, 'prior').paper,
      revised: score(favoriteRows, 'raw').paper,
    },
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const data = await readFile(new URL('./sample/model-inputs.json', import.meta.url), 'utf8')
  console.log(JSON.stringify(weatherLossAudit(JSON.parse(data).weather), null, 2))
}
