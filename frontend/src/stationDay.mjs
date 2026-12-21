const iso = ms => new Date(ms).toISOString()
const check = (ok, reason) => { if (!ok) throw Error(reason) }
const timestamp = s => typeof s === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(s) ? Date.parse(s) : NaN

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
