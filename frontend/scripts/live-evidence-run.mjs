// CLI intentionally has no time, ticker, host or credentials arguments.
import { appendFileSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { CITIES, OPEN_METEO_MODELS } from '../src/weatherOdds.ts'
import { captureDepth } from './forward-depth.mjs'
import { digest, eventPlan, iso, ladder, resolution, seal, snapshot, summary, verify, windows } from './live-evidence.mjs'

const listingUrl = event => 'https://external-api.kalshi.com/trade-api/v2/markets?event_ticker='+encodeURIComponent(event)+'&limit=100'
const weather = 'https://api.weather.gov'
async function read(url) {
  const response = await fetch(url, {headers:{'User-Agent':'Betting public research (https://github.com/nedpearson/Betting)',
    Accept:'application/geo+json, application/json'},
    credentials:'omit',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000)})
  if (!response.ok) throw Error(new URL(url).hostname+' HTTP '+response.status)
  const body = await response.json()
  return {body,receipt:{url,received:iso(Date.now()),httpDate:response.headers.get('date'),sha256:digest(body)}}
}

async function observe(city, window) {
  const plan = eventPlan(city.key,window.due)
  const grid = city.grid ?? {den:'BOU/75,66',aus:'EWX/158,87'}[city.key]
  const params = new URLSearchParams({latitude:String(city.lat),longitude:String(city.lon),hourly:'temperature_2m',
    models:OPEN_METEO_MODELS.join(','),temperature_unit:'fahrenheit',timezone:'GMT',past_days:'1',forecast_days:'3'})
  const [nws,om,obs] = await Promise.all([
    read(weather+'/gridpoints/'+grid+'/forecast/hourly'),
    read('https://api.open-meteo.com/v1/forecast?'+params),
    Date.now() >= plan.day.start ? read(weather+'/stations/'+city.station+'/observations?start='+
      encodeURIComponent(iso(plan.day.start).replace('.000Z','Z'))+'&limit=500') : null,
  ])
  const listing = await read(listingUrl(plan.event))
  const strikes = ladder(plan, listing.body)
  const books = new Map(await Promise.all(strikes.map(async ({ticker}) => [ticker,await captureDepth(ticker)])))
  const at = Date.now()
  const receipts = [nws,om,obs,listing].filter(Boolean).map(r=>r.receipt)
  if (receipts.some(r=> at-Date.parse(r.received)>45000 || at<Date.parse(r.received))) throw Error('Source receipt outside interval')
  return {...snapshot(plan,window,listing.body,books,
    {nwsHourly:nws.body,openMeteo:om.body,nwsObservations:obs?.body},at),receipts}
}

async function settle(rows, results, gaps) {
  const done = new Set(rows.flatMap(r=>r.results??[]).map(r=>r.id))
  const listings = new Map()
  for (const batch of rows) for (const original of batch.forecasts??[]) {
    const id = batch.key+'/'+original.city
    if (done.has(id) || original.day.end > Date.now()) continue
    // Bound unresolved requests. Old unresolved forecasts remain in pending.
    if (Date.now()-original.day.end > 14*86400000) continue
    try {
      if (!listings.has(original.event)) listings.set(original.event,await read(listingUrl(original.event)))
      const {body,receipt} = listings.get(original.event)
      const outcome = resolution(original,body,Date.parse(receipt.received))
      if (outcome) results.push({id,...outcome,receipt})
    } catch (e) { gaps.push({id,stage:'settlement',reason:e.message}) }
  }
}

const folder = process.argv[2]
const commit = process.env.GITHUB_SHA
if (!folder || !/^[a-f0-9]{40}$/.test(commit)) throw Error('Results folder and source commit required')
const file = join(folder,'records.jsonl')
const raw = existsSync(file) ? readFileSync(file,'utf8') : ''
if (raw && !raw.endsWith('\n')) throw Error('Truncated journal')
const rows = raw ? raw.slice(0,-1).split('\n').map(line=>JSON.parse(line)) : []
verify(rows)
if (rows.length && JSON.parse(readFileSync(join(folder,'summary.json'),'utf8')).head !== rows.at(-1).hash)
  throw Error('Summary and record heads disagree')
const now = Date.now(), startedAt = iso(now)
const version = digest(['../src/weatherOdds.ts','./forward-depth.mjs','./live-evidence.mjs','./live-evidence-run.mjs']
  .map(path=>readFileSync(new URL(path,import.meta.url),'utf8')))
const trigger = process.env.GITHUB_EVENT_NAME === 'workflow_dispatch' ? 'pilot' : process.env.CRON
const plan = windows(rows,now,trigger)
for (const window of plan) {
  const forecasts = [], gaps = [], results = []
  if (!window.missed) {
    for (const city of Object.values(CITIES)) {
      try {
        const row = await observe(city,window)
        forecasts.push(row)
        const missing = row.distribution.filter(r=>r.book?.yesMid == null).map(r=>r.ticker)
        if (missing.length) gaps.push({id:window.key+'/'+city.key,stage:'paired liquidity',missing})
      } catch (e) { gaps.push({id:window.key+'/'+city.key,stage:'capture',reason:e.message}) }
    }
    // Only previously published batches are settlement candidates.
    await settle(rows,results,gaps)
  }
  const record = seal(rows,{...window,startedAt,finishedAt:iso(Date.now()),commit,version,forecasts,gaps,results})
  appendFileSync(file,JSON.stringify(record)+'\n')
  rows.push(record)
  console.log(JSON.stringify({key:window.key,captured:forecasts.length,gaps,settled:results.length,head:record.hash}))
  if (!forecasts.length) console.log('::warning::Evidence window missed or no usable public forecast inputs')
}
if (plan.length) writeFileSync(join(folder,'summary.json'),JSON.stringify(summary(rows),null,2)+'\n')
else console.log('No new window. Duplicate and retroactive captures are disabled.')
