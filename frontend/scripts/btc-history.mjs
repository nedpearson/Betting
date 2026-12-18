// Usage (Node 24): node scripts/btc-history.mjs [last-close-ISO] [hours] [output-dir]
// Optional flags after output-dir: --rich-evidence --skip-empty-hours
// Without a directory, emit JSON to stdout. A directory also caches public
// responses for offline replay after Kalshi rotates its recent market history.
// Public, recently settled KXBTC hourly ranges only. No account or API key required.
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { gzipSync, gunzipSync } from 'node:zlib'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { setTimeout as sleep } from 'node:timers/promises'
import { btcDiagnostics, minuteSources } from './btc-evidence.mjs'
import { evaluateBtcContract } from '../api/_eval.ts'

const kalshi = 'https://external-api.kalshi.com/trade-api/v2'
const coinbase = 'https://api.exchange.coinbase.com/products/BTC-USD/candles'
const hour = 3600
const step = 300
const iso = seconds => new Date(seconds * 1000).toISOString()

async function json(url) {
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(30000) })
    if (r.ok) return r.json()
    if (attempt >= 3 || (r.status !== 429 && r.status < 500)) throw Error(`HTTP ${r.status} at ${url}`)
    await sleep(1000 * 2 ** attempt)
  }
}

async function snapshot(url, dir) {
  if (!dir) return json(url)
  const file = join(dir, 'raw', createHash('sha256').update(url).digest('hex') + '.json.gz')
  try {
    const saved = JSON.parse(gunzipSync(await readFile(file)))
    if (saved.url !== url) throw Error('Incorrect cache entry')
    return saved.data
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
  }
  const data = await json(url)
  await writeFile(file, gzipSync(JSON.stringify({url, fetchedAt: new Date().toISOString(), data})))
  return data
}

// Coinbase candles are keyed by START. Never read a candle still forming at cutoff.
export function spotHistory(candles, asOf) {
  const bars = Array.from({length: 12}, (_, i) => candles.get(asOf - (12 - i) * step))
  if (bars.some(b => !b || b.length < 5 || !b.slice(1, 5).every(x => Number.isFinite(x) && x > 0))) return null
  const spot = bars.at(-1)[4]
  if (spot <= 10000) return null // Same input guard as evaluateLiveMarkets.
  return {
    spot,
    changePct: 100 * (spot / bars[0][3] - 1),
    low: Math.min(...bars.map(b => b[1])),
    high: Math.max(...bars.map(b => b[2])),
  }
}

// Limit comparisons to five nearest listed ranges by center, using pre-close spot.
// Do not filter by eventual volume, interest, winning range, or final BRTI value.
export function rangesAt(markets, spot, asOf) {
  const distance = m => Math.abs((Number(m.floor_strike) + Number(m.cap_strike)) / 2 - spot)
  return markets.filter(m => m.strike_type === 'between' && m.floor_strike > 0 &&
      Number(m.cap_strike) > Number(m.floor_strike) &&
      Date.parse(m.open_time) <= asOf * 1000 && Date.parse(m.created_time) <= asOf * 1000)
    .sort((a, b) => distance(a) - distance(b) || a.ticker.localeCompare(b.ticker))
    .slice(0, 5)
}

export function selectContract(ranges, quotes, spot, asOf, close) {
  const priced = []
  for (const m of ranges) {
    // Kalshi candles are keyed by END, unlike Coinbase. Never use market-level
    // quotes from settled metadata, which reflect the final outcome.
    const candle = quotes.find(x => x.market_ticker === m.ticker)?.candlesticks
      ?.find(c => c.end_period_ts === asOf)
    const yesAsk = Number(candle?.yes_ask?.close_dollars)
    const yesBid = Number(candle?.yes_bid?.close_dollars)
    if (!String(candle?.yes_bid?.close_dollars ?? '').trim() ||
        !(yesAsk > 0 && yesAsk < 1 && yesBid >= 0 && yesBid <= yesAsk)) continue
    const model = evaluateBtcContract(m, spot, asOf * 1000, close * 1000, yesAsk)
    priced.push({ m, yesAsk, yesBid, model })
  }
  // Mirror the scanner's ranking of passing contracts by rounded edge. If none
  // passed, keep the nearest priced range for forecasting only, with zero size.
  const picks = priced.filter(x => x.model.recommendedContracts > 0)
  picks.sort((a, b) => Number(b.model.edge.toFixed(3)) - Number(a.model.edge.toFixed(3)))
  return picks[0] ?? priced[0]
}

export async function loadBtcHistory(lastClose, count, dir, {rich = false, skipEmpty = false} = {}) {
  const end = Date.parse(lastClose) / 1000
  if (!Number.isFinite(end) || end % hour || end >= Date.now() / 1000 ||
      !Number.isInteger(count) || count < 1 || count > 168) {
    throw Error('Expected a past UTC hourly close and 1–168 hourly events')
  }
  if (dir) await mkdir(join(dir, 'raw'), {recursive: true})
  const start = end - (count - 1) * hour
  const markets = new Map()
  const bars = new Map()
  let cursor = ''
  do {
    const url = kalshi + '/markets?series_ticker=KXBTC&status=settled&limit=1000' +
      '&max_close_ts=' + end + '&min_close_ts=' + start +
      (cursor ? '&cursor=' + encodeURIComponent(cursor) : '')
    const page = await snapshot(url, dir)
    for (const market of page.markets) {
      const close = Date.parse(market.close_time) / 1000
      if (!markets.has(close)) markets.set(close, [])
      markets.get(close).push(market)
    }
    cursor = page.cursor
  } while (cursor)

  // Leave room below Coinbase's 300 candle response limit.
  for (let t = start - hour - step; t < end; t += 24 * hour) {
    const url = coinbase + '?granularity=300&start=' + iso(t) + '&end=' + iso(Math.min(t + 24 * hour, end))
    for (const bar of await snapshot(url, dir)) bars.set(bar[0], bar)
  }

  const rows = []
  const evidenceSources = {}
  const emptyHours = []
  for (let close = start; close <= end; close += hour) {
    if (skipEmpty && !markets.has(close)) {
      // Confirm the listing is absent even without the settlement filter.
      // Never silently skip unsettled contracts or gaps in the settled page set.
      const url = kalshi + '/markets?series_ticker=KXBTC&limit=1&min_close_ts=' + (close-1) + '&max_close_ts=' + (close+1)
      const listing = await snapshot(url, dir)
      if (!Array.isArray(listing.markets) || listing.markets.length) {
        throw Error('Unconfirmed KXBTC listing gap at ' + iso(close))
      }
      emptyHours.push(iso(close))
      console.error('Missing KXBTC listing at', iso(close))
      continue
    }
    const asOf = close - step
    const history = spotHistory(bars, asOf)
    if (!history) throw Error('Missing trailing BTC candles at ' + iso(asOf))
    const { spot, changePct, low, high } = history
    const ranges = rangesAt(markets.get(close) ?? [], spot, asOf)
    if (!ranges.length) throw Error('Missing KXBTC ranges at ' + iso(asOf))
    const candlesUrl = kalshi + '/markets/candlesticks?market_tickers=' + ranges.map(m => encodeURIComponent(m.ticker)).join(',') +
      '&start_ts=' + (asOf - 60) + '&end_ts=' + asOf + '&period_interval=1'
    const quotes = await snapshot(candlesUrl, dir)
    const chosen = selectContract(ranges, quotes.markets, spot, asOf, close)
    if (!chosen) throw Error('No usable KXBTC quote at ' + iso(asOf))
    const { m, yesAsk, yesBid, model } = chosen
    if (!['yes', 'no'].includes(m.result) || !(Date.parse(m.settlement_ts) >= close * 1000) ||
        !m.rules_primary?.includes('BRTI')) {
      throw Error('Missing final settlement for ' + m.ticker)
    }
    const extras = []
    if (rich) {
      const urls = minuteSources(asOf)
      const [cb, bs] = await Promise.all(urls.map(url => snapshot(url, dir)))
      evidenceSources[m.ticker] = urls
      extras.push(...btcDiagnostics({asOf, spot, floor: Number(m.floor_strike), cap: Number(m.cap_strike)}, cb, bs))
    }
    rows.push({
      ticker: m.ticker, asOf: iso(asOf), close: iso(close), settledAt: new Date(m.settlement_ts).toISOString(),
      domain: 'btc', baseline: model.pPoint, yesAsk, yesBid,
      side: model.recommendedContracts ? 'yes' : null, quantity: model.recommendedContracts,
      outcome: Number(m.result === 'yes'),
      evidence: [
        `Coinbase BTC-USD last completed 5-minute close $${spot}. Trailing hour $${low} to $${high}, change ${changePct.toFixed(2)}%.`,
        `YES if final-minute average CF Benchmarks BRTI is $${m.floor_strike} through $${m.cap_strike}. Five minutes remain.`,
        'Baseline assumes 3.5% daily volatility and lognormal diffusion from Coinbase spot. No adjustment for BRTI basis or averaging.',
        ...extras,
      ],
      sources: [
        kalshi + '/markets/' + encodeURIComponent(m.ticker), candlesUrl,
        coinbase + '?granularity=300&start=' + iso(asOf - hour) + '&end=' + iso(asOf),
      ],
    })
  }
  if (!rows.length) throw Error('No listed KXBTC hours in window')
  if (dir && rich) await writeFile(join(dir, 'evidence-sources.json'), JSON.stringify(evidenceSources, null, 2) + '\n')
  if (dir && skipEmpty) await writeFile(join(dir, 'empty-hours.json'), JSON.stringify(emptyHours, null, 2) + '\n')
  return rows
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {positionals, values} = parseArgs({allowPositionals: true, options: {
    'rich-evidence': {type: 'boolean'}, 'skip-empty-hours': {type: 'boolean'},
  }})
  if (positionals.length > 3) throw Error('Expected last-close-ISO, hours and output-dir')
  const [lastClose = '2026-12-17T00:00:00Z', count = '36', dir] = positionals
  const rows = await loadBtcHistory(lastClose, Number(count), dir, {
    rich: values['rich-evidence'], skipEmpty: values['skip-empty-hours'],
  })
  console.error('KXBTC at T−5m, best qualifying edge of five nearest listed ranges, otherwise nearest quoted.')
  console.error(rows.length, 'events,', rows.filter(x => x.side).length, 'candidates. Candle prices do not establish fills.')
  if (dir) await writeFile(join(dir, 'rows.json'), JSON.stringify(rows, null, 2) + '\n')
  else console.log(JSON.stringify(rows, null, 2))
}
