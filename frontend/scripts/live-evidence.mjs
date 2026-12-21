// Research only. No private feeds, recommendations, accounts or orders.
import { createHash } from 'node:crypto'
import { CITIES, climateDay, highDistribution, yesProbability, OPEN_METEO_MODELS } from '../src/weatherOdds.ts'

export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const iso = ms => new Date(ms).toISOString()
const HOUR = 3600000
const times = [3, 16, 20]
const month = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
const check = (ok, reason) => { if (!ok) throw Error(reason) }
const timestamp = s => typeof s === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(s) ? Date.parse(s) : NaN

// The UTC calendar date is the target for these three windows. No date
// argument, reconstructed entries, retries of failed observations or overwrites.
export function windows(rows, now, trigger) {
  const today = Math.floor(now / (24*HOUR)) * 24*HOUR
  const plan = []
  const used = new Set(rows.map(r => r.key))
  const first = rows.length ? timestamp(rows[0].startedAt) : now
  check(first <= now && (trigger === 'pilot' || times.some(h => trigger === '17 '+h+' * * *')), 'Invalid clock or trigger')
  const start = Math.floor(first / (24*HOUR)) * 24*HOUR
  for (let day = start; day <= today; day += 24*HOUR) {
    for (const h of times) {
      const due = day + h*HOUR + 17*60000, until = due + 45*60000
      const key = iso(due)
      const scheduled = trigger === '17 '+h+' * * *'
      if (used.has(key) || now < due || (first >= until && (rows.length || !scheduled))) continue
      if (now >= until) plan.push({key, missed:true})
      else if (scheduled) plan.push({key, due, until, slot:h+'UTC'})
    }
  }
  const key = iso(today).slice(0,10) + '/pilot'
  if (trigger === 'pilot' && !used.has(key)) plan.push({key, due:now, until:today+24*HOUR, slot:'pilot'})
  return plan
}

export function eventPlan(cityKey, instant) {
  const city = CITIES[cityKey], d = new Date(instant)
  const stamp = iso(instant).slice(2,4) + month[d.getUTCMonth()].toUpperCase() + iso(instant).slice(8,10)
  const event = city.series + '-' + stamp
  return {city, event, day:climateDay(event,city),
    dateLabel:month[d.getUTCMonth()] + ' ' + d.getUTCDate() + ', ' + d.getUTCFullYear()}
}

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

function measuredQuote(book, at) {
  const t = timestamp(book?.observedAt)
  if (!(t <= at && at-t <= 5000)) return null
  const {yes,no,observedAt} = book
  const valid = level => Number.isFinite(level?.ask) && level.ask > 0 && level.ask < 1 && Number.isFinite(level.size) && level.size > 0
  if ((yes && !valid(yes)) || (no && !valid(no)) || (!yes && !no)) return null
  if (yes && no && yes.ask + no.ask <= 1) return null
  const paired = yes?.size >= 1 && no?.size >= 1
  return {observedAt,yes,no,exchangeTimestamp:null,yesMid:paired ? (yes.ask+1-no.ask)/2 : null}
}

// NWS can return a cursor even when every subsequent row is from yesterday.
// Follow only the exact station endpoint and keep each page's original receipt.
export async function stationDay(plan, read) {
  // Retry only an interrupted GET once within this capture. No replay of
  // a published window, semantic failures or incomplete station data.
  let retried = false
  async function request(url) {
    try { return await read(url) }
    catch (e) {
      if (retried || e?.name !== 'TimeoutError') throw e
      retried = true
      return read(url)
    }
  }
  const station = 'https://api.weather.gov/stations/'+plan.city.station
  const endpoint = station+'/observations'
  const {start,end} = plan.day
  let url = endpoint+'?start='+encodeURIComponent(iso(start).replace('.000Z','Z'))+'&limit=500'
  const features = [], receipts = [], cursors = new Set()
  let prior = Infinity
  for (let page=0; page<3; page++) {
    const {body,receipt} = await request(url)
    const received = timestamp(receipt.received)
    check(receipt.url === url && received >= start && received < end &&
      Array.isArray(body?.features) && body.features.length > 0 && body.features.length <= 500,
    'Invalid or empty NWS page')
    receipts.push(receipt)
    for (const feature of body.features) {
      const p = feature?.properties, t = timestamp(p?.timestamp)
      check(p?.station === station && t <= received && t < prior,
        'Unexpected station, duplicate, future or unsorted NWS observation')
      // Allow the hourly METAR cadence and reporting jitter. No infilling.
      if (Number.isFinite(prior) && prior > start && prior-Math.max(start,t) > 90*60000)
        throw Error('Gap in NWS observations at '+plan.city.station+' from '+iso(Math.max(start,t))+' to '+iso(prior))
      prior = t
      if (t >= start) features.push(feature)
    }
    const next = body.pagination?.next
    if (prior <= start || next == null) {
      check(features.length && prior-start <= 90*60000, 'Missing NWS day-start coverage')
      return {body:{features}, receipts}
    }
    check(typeof next === 'string' && next.startsWith(endpoint+'?cursor=') &&
      next.length <= 2048 && !/[&#\s]/.test(next), 'Invalid NWS pagination target')
    const cursor = decodeURIComponent(next.slice(endpoint.length + '?cursor='.length))
    check(cursor && /^[A-Za-z0-9_+\/=-]+$/.test(cursor) && !cursors.has(cursor), 'Invalid or repeated NWS cursor')
    cursors.add(cursor)
    url = endpoint+'?cursor='+encodeURIComponent(cursor)
  }
  throw Error('NWS observation pagination limit exceeded')
}

export function snapshot(plan, window, listing, books, inputs, at) {
  const {city,event,day} = plan
  check(at >= window.due && at < window.until && at < day.end-60000, 'Outside capture window')
  const contracts = ladder(plan,listing)
  check(listing.markets.every(m => m.status === 'active' && !m.result && !m.settlement_ts &&
    !m.expiration_value && timestamp(m.open_time) <= at), 'Market closed, resolved or not yet open')
  const {nwsObservations,nwsHourly,openMeteo} = inputs
  const started = at >= day.start
  if (started) {
    const obs = nwsObservations?.features
    check(Array.isArray(obs) && obs.length && !nwsObservations.pagination?.next &&
      obs.every(({properties:p}) => p?.station === 'https://api.weather.gov/stations/'+city.station &&
        timestamp(p.timestamp) >= day.start && timestamp(p.timestamp) <= at) &&
      new Set(obs.map(f=>timestamp(f.properties.timestamp))).size === obs.length, 'Station data missing, duplicated or mismatched')
  }
  const f = highDistribution({ticker:event,now:at,nwsHourly,nwsObservations,openMeteo,minuteTemp:null})
  check(f && f.blend && f.forecast_inputs.nws_updated_at && f.models.some(m => m.id === 'nws') &&
    (!started || (f.current && f.running)), 'Required forecast or recent observation missing')
  check(OPEN_METEO_MODELS.every(id => f.models.some(m=>m.id === id)), 'Incomplete public forecast ensemble')
  const distribution = contracts.map(strike => ({
    ticker:strike.ticker, yes:yesProbability(strike,f.dist), book:measuredQuote(books.get(strike.ticker),at)
  }))
  check(distribution.every(r => Number.isFinite(r.yes) && r.yes >= 0 && r.yes <= 1) &&
    Math.abs(distribution.reduce((s,r)=>s+r.yes,0)-1) < 1e-8, 'Invalid probability mass')
  const {dist,models,forecast_inputs,current,running,warnings} = f
  return {city:city.key,station:city.station,event,day,asOf:iso(at),contracts,distribution,
    dist,models,forecast_inputs,current,running,warnings}
}

export function resolution(original, listing, now) {
  const at = timestamp(original.asOf)
  const plan = eventPlan(original.city,at)
  check(original.event === plan.event && at < plan.day.end-60000 &&
    digest(ladder(plan,listing)) === digest(original.contracts), 'Contract changed after capture')
  if (!listing.markets.every(m => m.status === 'finalized')) return null
  let high, settled = 0
  for (const m of listing.markets) {
    const t = timestamp(m.settlement_ts)
    check(t >= plan.day.end && t <= now && t > at, 'Settlement time invalid')
    settled = Math.max(settled,t)
    check(typeof m.expiration_value === 'string' && /^-?\d+(\.0+)?$/.test(m.expiration_value) &&
      Number.isSafeInteger(+m.expiration_value) && (high === undefined || +m.expiration_value === high),
    'Inconsistent official temperature')
    high = +m.expiration_value
    const c = original.contracts.find(c=>c.ticker === m.ticker)
    const hit = high >= (c.lower??-Infinity) && high <= (c.upper??Infinity)
    check(m.result === (hit ? 'yes' : 'no'), 'Official result disagrees with bounds')
  }
  return {high,settledAt:iso(settled),winner:listing.markets.find(m=>m.result==='yes').ticker}
}

// Chain each batch, including misses. Branch history provides the external
// timestamp and prior head. A digest alone cannot prevent a branch rewrite.
export function seal(rows, batch) {
  const entry = {...batch, previous:rows.at(-1)?.hash??null}
  return {...entry,hash:digest(entry)}
}

// Validate the sealed values, never regenerate forecasts with a later model.
function replayForecast(row, entry) {
  const at = timestamp(row.asOf)
  check(Object.hasOwn(CITIES,row.city) && at >= timestamp(entry.startedAt) && at <= timestamp(entry.finishedAt) &&
    at >= entry.due && at < entry.until, 'Invalid forecast time or city')
  const plan = eventPlan(row.city,at)
  check(row.station === plan.city.station && row.event === plan.event && digest(row.day) === digest(plan.day) &&
    at < plan.day.end-60000, 'Unexpected forecast event')
  // Reuse the capture checks for ticker suffixes, ranges, settlement rules and close.
  const expected = ladder(plan,{markets:row.contracts.map(c=>({...c,market_type:'binary',
    event_ticker:plan.event,rules_primary:c.rules,close_time:c.close}))})
  check(Array.isArray(row.distribution) && row.distribution.length === expected.length, 'Incomplete distribution')
  let mass = 0
  for (const [i,c] of expected.entries()) {
    const {secondaryHash} = row.contracts[i]
    check(/^[a-f0-9]{64}$/.test(secondaryHash) && digest({...c,secondaryHash}) === digest(row.contracts[i]),
      'Changed contract metadata')
    const r = row.distribution[i]
    check(r.ticker === c.ticker && Number.isFinite(r.yes) && r.yes >= 0 && r.yes <= 1, 'Invalid probability or ticker')
    check(r.book === null || (timestamp(r.book?.observedAt) >= timestamp(entry.startedAt) &&
      digest(measuredQuote(r.book,at)) === digest(r.book)), 'Invalid quote or midpoint')
    mass += r.yes
  }
  check(Math.abs(mass-1) < 1e-8, 'Invalid probability mass')
}

export function verify(rows) {
  const used = new Set(), pending = new Map(), settled = new Map()
  let head = null, last = -Infinity
  for (const {hash,...entry} of rows) {
    const start = timestamp(entry.startedAt), finish = timestamp(entry.finishedAt)
    check(entry.previous === head && hash === digest(entry) && !used.has(entry.key) &&
      start >= last && finish >= start && Array.isArray(entry.forecasts) && Array.isArray(entry.results),
      'Invalid, duplicate or reordered evidence')
    head = hash; used.add(entry.key); last = start
    if (entry.missed) {
      check(!entry.results.length && !entry.forecasts.length && timestamp(entry.key)+45*60000 <= start,
        'Missed window cannot contain evidence')
      continue
    }
    const trigger = entry.slot === 'pilot' ? 'pilot' : '17 '+new Date(entry.due).getUTCHours()+' * * *'
    const slot = windows([],start,trigger).find(w=>w.key === entry.key)
    check(slot && !slot.missed && slot.due === entry.due && slot.until === entry.until &&
      slot.slot === entry.slot, 'Invalid window')
    // Resolve only earlier batches. Delete each consumed ID before accepting another.
    for (const r of entry.results) {
      const original = pending.get(r.id)
      check(original && Number.isSafeInteger(r.high), 'Unknown or duplicate resolution')
      const t = timestamp(r.settledAt), received = timestamp(r.receipt?.received)
      check(t >= original.day.end && t <= received && received >= start && received <= finish, 'Invalid resolution time')
      const winner = original.contracts.find(c=>r.high >= (c.lower??-Infinity) && r.high <= (c.upper??Infinity))
      const label = digest([r.high,r.winner,r.settledAt])
      check(winner && r.winner === winner.ticker && (!settled.has(original.event) || settled.get(original.event) === label),
        'Winner or temperature mismatch')
      settled.set(original.event,label)
      pending.delete(r.id)
    }
    for (const row of entry.forecasts) {
      replayForecast(row,entry)
      const id = entry.key+'/'+row.city
      check(!pending.has(id) && !settled.has(row.event), 'Duplicate or post-settlement forecast')
      pending.set(id,row)
    }
  }
}

// Matched Brier comparisons require two-sided, one-contract depth across the
// entire ladder. No imputation, normalization, or pooling across model builds.
export function summary(rows) {
  verify(rows)
  const outcomes = new Map(rows.flatMap(row => row.results??[]).map(r => [r.id,r]))
  const groups = {}, errors = [], pending = []
  for (const batch of rows) for (const row of batch.forecasts??[]) {
    const id = batch.key+'/'+row.city
    if (!outcomes.has(id)) { pending.push(id); continue }
    const result = outcomes.get(id)
    const group = [batch.version,batch.slot,row.city].join('/')
    const g = groups[group] ??= {settled:0,allForecastBrier:null,paired:0,modelBrier:null,midpointBrier:null}
    g.settled++
    const scores = row.distribution.map(r => {
      const y = Number(result.winner === r.ticker)
      return {ticker:r.ticker,y,modelError:r.yes-y,midpointError:r.book?.yesMid == null ? null : r.book.yesMid-y}
    })
    errors.push({id,high:result.high,scores})
    const forecastLoss = scores.reduce((s,r)=>s+r.modelError**2,0)/scores.length
    g.allForecastBrier = ((g.allForecastBrier??0)*(g.settled-1)+forecastLoss)/g.settled
    if (scores.some(s=>s.midpointError === null)) continue
    g.paired++
    for (const [key,field] of [['modelBrier','modelError'],['midpointBrier','midpointError']]) {
      const mean = scores.reduce((s,r)=>s+r[field]**2,0)/scores.length
      g[key] = ((g[key]??0)*(g.paired-1)+mean)/g.paired
    }
  }
  return {status:'RESEARCH ONLY',actionable:false,model:'Public inputs only. Open-Meteo run vintage unverified. No MinuteTemp.',
    baseline:'Descriptive only. Mean binary Brier per complete event versus paired top-of-book midpoint. No fills or returns.',
    head:rows.at(-1)?.hash??null,missed:rows.filter(r=>r.missed).map(r=>r.key),
    gaps:rows.flatMap(r=>r.gaps??[]),pending,groups,errors}
}
