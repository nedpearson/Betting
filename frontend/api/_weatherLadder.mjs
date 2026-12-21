// Shared between public evidence and the separate, owner-only comparison.
import {createHash} from 'node:crypto'
export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const iso = ms => new Date(ms).toISOString()
const check = (ok, reason) => { if (!ok) throw Error(reason) }
const timestamp = s => typeof s === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(s) ? Date.parse(s) : NaN

export function ladder(plan, listing) {
  const {event,city,day,dateLabel} = plan
  const markets = listing?.markets
  check(!listing?.cursor && Array.isArray(markets) && markets.length === 6, 'Incomplete market list')
  const seen = new Set()
  const rows = markets.map(m => {
    const {floor_strike:lo,cap_strike:hi,strike_type:type} = m
    let lower, upper, suffix, phrase
    if (type === 'less' && Number.isInteger(hi) && lo == null) {
      lower = null; upper = hi-1; suffix = 'T'+hi; phrase = 'less than '+hi
    } else if (type === 'greater' && Number.isInteger(lo) && hi == null) {
      lower = lo+1; upper = null; suffix = 'T'+lo; phrase = 'greater than '+lo
    } else if (type === 'between' && Number.isInteger(lo) && hi === lo+1) {
      lower = lo; upper = hi; suffix = 'B'+(lo+0.5); phrase = 'between '+lo+'-'+hi
    } else throw Error('Unexpected strike')
    check(m.market_type === 'binary' && m.event_ticker === event && m.ticker === event+'-'+suffix &&
      !seen.has(m.ticker) && timestamp(m.close_time) === day.end - 60000, 'Contract identity or close mismatch')
    seen.add(m.ticker)
    const end = '(CLI'+city.station.slice(1)+') for '+dateLabel+', is '+phrase+
      '° fahrenheit according to The Weather Company, then the market resolves to Yes.'
    check(m.rules_primary?.startsWith('If the maximum temperature recorded at ') &&
      m.rules_primary.endsWith(end), 'Unsupported settlement rule')
    return {ticker:m.ticker,lower,upper,strike_type:type,floor_strike:lo??null,cap_strike:hi??null,
      close:iso(timestamp(m.close_time)),rules:m.rules_primary,secondaryHash:digest(m.rules_secondary??null)}
  }).sort((a,b) => (a.lower??-Infinity)-(b.lower??-Infinity))
  check(rows[0].lower === null && rows.at(-1).upper === null &&
    rows.slice(1).every((r,i) => rows[i].upper !== null && r.lower === rows[i].upper+1),
  'Overlapping or missing bracket')
  return rows
}
