import history from './quarterHistory.json' with {type:'json'}
import type { QuickMarket } from './quarterHighlights'
import { quoteNumber } from './quoteMath.ts'

// One $1 binary contract at the ask. Keep the fee, 0.5¢ slippage and 3¢
// expected net in hundredths of a cent until after the feasibility check.
function hurdle(ask: number) {
  const ticks = Math.round(ask * 10000)
  const feeCents = Math.ceil(7 * ticks * (10000 - ticks) / 100000000)
  const cost = ticks + 100 * feeCents + 50
  return {ask, feeCents, breakEven: cost / 10000, required: cost + 300 <= 10000 ? (cost + 300) / 10000 : null}
}

// readQuarter has already checked freshness, depth and complementary prices.
// Price requirements are independent of favorite status and sample coverage.
export function priceHurdles(row: QuickMarket) {
  if (!(row.seconds > 30 && row.seconds <= 900 && row.spread > 0 && row.spread <= 3)) return null
  const yes = quoteNumber(row.market.yes_ask), no = quoteNumber(row.market.no_ask)
  if (yes === null || no === null || !(yes > 0 && yes < 1 && no > 0 && no < 1)
    || Math.round((yes + no - 1) * 10000) / 100 !== row.spread) return null
  return {YES: hurdle(yes), NO: hurdle(no)}
}

// The most recent completed minute is the only eligible historical clock.
// A sample is a description of a dated group, never an input to qualification.
export function comparable(row: QuickMarket) {
  const {favorite: side, seconds, series, market, midpoint} = row
  const minutes = Math.ceil(seconds / 60)
  const cutoff = Date.parse(history.through + 'T00:00:00Z') + 86400000
  const pair = priceHurdles(row)
  if (!pair || !side || minutes > 14 ||
      !(cutoff <= Date.parse(market.open_time)) || history.schema !== 1) return null
  const reference = Math.round((side === 'YES' ? midpoint : 1 - midpoint) * 20000) / 20000
  const band = Math.floor(reference * 10)
  if (!(reference > .5 && reference < 1)) return null
  const {ask, breakEven} = side === 'YES' ? pair.YES : pair.NO
  const key = [series,minutes,side.toLowerCase(),band].join('/')
  const buckets: Record<string, number[]> = history.buckets
  const [count,wins,days,netUsd] = buckets[key] ?? [0,0,0,null]
  if (!(Number.isSafeInteger(count) && Number.isSafeInteger(wins) && Number.isSafeInteger(days)
     && wins >= 0 && days >= 0 && wins <= count && days <= Math.min(28,count)
     && (!count || (days > 0 && Number.isFinite(netUsd))))) return null
  return {side,ask,breakEven,reference,minutes,low:band/10,
    high:(band+1)/10,count,wins,days,netUsd,from:history.from,through:history.through}
}
