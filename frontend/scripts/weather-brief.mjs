// Node 24. Public forward/summary.json to a short redacted weather brief.
// Totals only. No tickers, balances, MinuteTemp readings, city rows or private fills.
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

export const PUBLIC_SUMMARY_URL =
  'https://raw.githubusercontent.com/nedpearson/Betting/research-results/forward/summary.json'

const money = n => {
  const sign = n < 0 ? '-' : ''
  return `${sign}$${Math.abs(n).toFixed(3).replace(/0+$/, '').replace(/\.$/, '')}`
}
const num = n => Number(n).toString()

function requireValid(ok, message) {
  if (!ok) throw Error(message)
}

function paperLine(label, paper) {
  requireValid(paper && Number.isFinite(paper.trades) && Number.isFinite(paper.wins)
    && Number.isFinite(paper.net) && Number.isFinite(paper.netWithHalfCentSlippage),
    `Missing forward paper totals for ${label}`)
  return `Forward paper ${label}: ${paper.trades} trades, ${paper.wins} wins, `
    + `${money(paper.net)} after fees, ${money(paper.netWithHalfCentSlippage)} after fees and 0.5¢ slippage.`
}

function scoreLine(label, score, settled) {
  requireValid(score && Number.isFinite(score.accuracy) && Number.isFinite(score.brier)
    && Number.isFinite(score.logLoss), `Missing forward paper scores for ${label}`)
  return `Forward paper ${label}: accuracy ${num(score.accuracy)}, Brier ${num(score.brier)}, `
    + `log loss ${num(score.logLoss)}, sample size ${settled} settled.`
}

export function weatherBrief(summary) {
  requireValid(summary && summary.version === 1, 'Unsupported forward summary')
  requireValid(typeof summary.start === 'string' && typeof summary.end === 'string'
    && typeof summary.updated === 'string', 'Missing forward paper dates')
  const weather = summary.weather
  requireValid(weather && Number.isFinite(weather.recorded) && Number.isFinite(weather.settled)
    && Number.isFinite(weather.pending) && Number.isFinite(weather.missed),
    'Missing forward paper weather sample sizes')
  requireValid(weather.scores?.market, 'Missing forward paper midpoint baseline')

  const lines = [
    'Forward paper weather brief. Totals only. No trade instruction.',
    `Forward paper window: ${summary.start} to ${summary.end}.`,
    `Forward paper summary updated: ${summary.updated}.`,
    `Forward paper weather sample: ${weather.recorded} recorded, ${weather.settled} settled, `
      + `${weather.pending} pending, ${weather.missed} missed.`,
    scoreLine('midpoint baseline', weather.scores.market, weather.settled),
  ]

  for (const [key, label] of [
    ['prior', 'Current'],
    ['raw', 'Revised'],
    ['blend', 'New + market'],
    ['priorBlend', 'Previous + market'],
    ['rolling', 'Rolling adjustment'],
  ]) {
    const score = weather.scores[key]
    requireValid(score, `Missing forward paper ${label} scores`)
    lines.push(scoreLine(label, score, weather.settled))
    lines.push(paperLine(label, score.paper))
  }

  const comparison = summary.comparison
  if (comparison?.weather?.scores) {
    requireValid(typeof comparison.start === 'string', 'Missing forward paper comparison start')
    lines.push(`Forward paper matched comparison start: ${comparison.start}.`)
    lines.push(`Forward paper matched weather sample: ${comparison.weather.recorded} recorded, `
      + `${comparison.weather.settled} settled, ${comparison.weather.pending} pending, `
      + `${comparison.weather.missed} missed.`)
    lines.push(paperLine('matched Current', comparison.weather.scores.prior?.paper))
    lines.push(paperLine('matched Revised', comparison.weather.scores.raw?.paper))
    lines.push(paperLine('matched Winner + value', comparison.weather.scores.winner?.paper))
  }

  lines.push('Forward paper note: midpoint Brier is the baseline. Aggregate totals cannot approve real-money use.')
  const brief = lines.join('\n')
  requireValid(!/KXHIGH|MinuteTemp|balance|ticker|nyc|mia|chi|lax/i.test(brief),
    'Brief leaked a non-aggregate field')
  return brief
}

export async function loadSummary(source = PUBLIC_SUMMARY_URL) {
  if (/^https?:\/\//.test(source)) {
    const response = await fetch(source, { headers: { accept: 'application/json' } })
    requireValid(response.ok, `Could not download public summary (${response.status})`)
    return response.json()
  }
  return JSON.parse(await readFile(source, 'utf8'))
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url
if (isMain) {
  const source = process.argv[2] || PUBLIC_SUMMARY_URL
  const brief = weatherBrief(await loadSummary(source))
  process.stdout.write(brief + '\n')
}
