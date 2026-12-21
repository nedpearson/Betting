// Node 24. Run from frontend. The second date is exclusive, both dates are UTC.
// Create the ignored data directory before redirecting stdout into it on a clean checkout.
// node -e "require('node:fs').mkdirSync('data',{recursive:true})"
// node scripts/coinbase-minute.mjs 2026-11-23 2026-12-21 > data/spot.json
// node scripts/coinbase-minute.mjs --offline 2026-11-23 2026-12-21 > data/replay.json
// For the independent earlier sample, use 2026-10-26 2026-11-23 and a distinct output.
// Stdout contains sorted [unixStartSeconds, open, high, low, close, volume] by asset.
// Gaps are omitted and counted. A minute's close is unavailable before its end.
// Coinbase is a spot proxy, never the CF Benchmarks settlement label.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

const assets = ['BTC', 'ETH', 'SOL', 'XRP']
const directory = new URL('../data/coinbase/', import.meta.url)
const iso = seconds => new Date(seconds * 1000).toISOString()
function midnight(date) {
  const ts = Date.parse(date + 'T00:00:00Z') / 1000
  if (!Number.isInteger(ts) || iso(ts).slice(0, 10) !== date) throw Error('Use UTC YYYY-MM-DD dates')
  return ts
}

export function parseBars(input, start, end) {
  if (!Array.isArray(input) || input.length > 300) throw Error('Unexpected Coinbase response')
  const bars = new Map()
  for (const row of input) {
    if (!Array.isArray(row) || row.length !== 6) throw Error('Invalid candle shape')
    const [t, low, high, open, close, volume] = row
    if (!row.every(Number.isFinite) || !Number.isInteger(t) || t % 60 !== 0 ||
        low <= 0 || low > Math.min(open, close) || high < Math.max(open, close) || volume < 0)
      throw Error('Invalid minute at ' + t)
    // Coinbase can prepend observations older than the requested range.
    if (t < start || t >= end) continue
    const bar = [t, open, high, low, close, volume]
    if (bars.has(t) && bars.get(t).some((n, i) => n !== bar[i]))
      throw Error('Conflicting candles at ' + iso(t))
    bars.set(t, bar)
  }
  if (input.length && !bars.size) throw Error('No candles match requested range')
  return [...bars.values()].sort((a, b) => a[0] - b[0])
}

let nextStart = 0
async function download(url) {
  for (let attempt = 0; ; attempt++) {
    // Shared start gate across workers and retries, including after a 429.
    while (Date.now() < nextStart) await sleep(nextStart - Date.now())
    nextStart = Date.now() + 350
    const r = await fetch(url, { credentials:'omit', redirect:'error', signal:AbortSignal.timeout(20000) })
      .catch(() => null)
    if (r?.ok) return {url, data:await r.json(), receivedAt:new Date().toISOString()}
    if (attempt >= 4 || (r && r.status !== 429 && r.status < 500))
      throw Error('Coinbase ' + (r?.status ?? 'network error') + ' ' + url)
    const waitMs = Math.max(1000 * 2 ** attempt, Number(r?.headers.get('retry-after')) * 1000 || 0)
    if (r?.status === 429) nextStart = Math.max(nextStart, Date.now() + waitMs)
    await sleep(waitMs)
  }
}

async function page(asset, start, end, offline) {
  const url = 'https://api.exchange.coinbase.com/products/' + asset + '-USD/candles?granularity=60' +
    '&start=' + iso(start) + '&end=' + iso(end - 60)
  const file = new URL(asset + '-' + start + '-' + end + '.json', directory)
  let cached
  try {
    cached = JSON.parse(await readFile(file, 'utf8'))
  } catch (err) {
    if (err.code !== 'ENOENT' || offline) throw err
    cached = await download(url)
    const bars = parseBars(cached.data, start, end)
    await writeFile(file, JSON.stringify(cached) + '\n', {flag:'wx'})
    return bars
  }
  if (cached.url !== url || !(Date.parse(cached.receivedAt) >= end*1000))
    throw Error('Wrong or premature Coinbase cache ' + file.pathname)
  return parseBars(cached.data, start, end)
}

export async function candles(from, until, offline = false) {
  const start = midnight(from), end = midnight(until)
  if (!(start < end && end * 1000 <= Date.now())) throw Error('Choose completed UTC days')
  if (!offline) await mkdir(directory, {recursive:true})
  const result = Object.fromEntries(assets.map(asset => [asset, []]))
  const queue = []
  for (let t = start; t < end; t += 300 * 60) {
    for (const asset of assets) queue.push([asset, t, Math.min(end, t + 300 * 60)])
  }
  async function worker() {
    while (queue.length) {
      const [asset, a, b] = queue.shift()
      result[asset].push(...await page(asset, a, b, offline))
    }
  }
  await Promise.all(Array.from({length:6}, worker))
  for (const rows of Object.values(result)) rows.sort((a, b) => a[0] - b[0])
  return result
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2)
  const offline = args[0] === '--offline'
  if (offline) args.shift()
  if (args.length !== 2) throw Error('Usage: coinbase-minute.mjs [--offline] START_DATE END_EXCLUSIVE')
  const result = await candles(args[0], args[1], offline)
  const expected = (midnight(args[1]) - midnight(args[0])) / 60
  for (const [asset, bars] of Object.entries(result))
    console.error(asset, bars.length, '/', expected, 'minutes, missing', expected - bars.length)
  console.log(JSON.stringify(result))
}
