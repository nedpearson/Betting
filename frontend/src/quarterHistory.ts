import history from './quarterHistory.json'
import type { QuickMarket } from './quarterHighlights'

// The most recent completed minute is the only eligible historical clock.
// A sample is a description of a dated group, never an input to qualification.
export function comparable(row: QuickMarket) {
  const {favorite: side, seconds, series, market, midpoint} = row
  const minutes = Math.ceil(seconds / 60)
  const cutoff = Date.parse(history.through + 'T00:00:00Z') + 86400000
  if (!side || !(seconds > 30 && minutes <= 14 && row.spread > 0 && row.spread <= 3) ||
      !(cutoff <= Date.parse(market.open_time)) || history.schema !== 1) return null
  const reference = Math.round((side === 'YES' ? midpoint : 1 - midpoint) * 20000) / 20000
  const band = Math.floor(reference * 10)
  const price = Number(side === 'YES' ? market.yes_ask : market.no_ask)
  const ticks = Math.round(price * 10000)
  if (!(reference > .5 && reference < 1 && ticks > 0 && ticks < 10000 && price === ticks / 10000)) return null
  const feeCents = Math.ceil(7 * ticks * (10000 - ticks) / 100000000)
  const key = [series,minutes,side.toLowerCase(),band].join('/')
  const buckets: Record<string, number[]> = history.buckets
  const [count,wins,days,netUsd] = buckets[key] ?? [0,0,0,null]
  if (!(Number.isSafeInteger(count) && Number.isSafeInteger(wins) && Number.isSafeInteger(days)
     && wins >= 0 && days >= 0 && wins <= count && days <= Math.min(28,count)
     && (!count || (days > 0 && Number.isFinite(netUsd))))) return null
  return {side,ask:price,breakEven:(ticks + 100*feeCents + 50)/10000,reference,minutes,low:band/10,
    high:(band+1)/10,count,wins,days,netUsd,from:history.from,through:history.through}
}
