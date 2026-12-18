// Node 24: node scripts/btc-model-rows.mjs output-dir [--week [cache-dir]]
// Rebuild from public feeds or from btc-{dev,test,fresh}/raw snapshots. No scoring.
import {readdir, readFile, writeFile, mkdir} from 'node:fs/promises'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {pathToFileURL} from 'node:url'
import {gunzipSync} from 'node:zlib'
import {btcMinuteFeatures, btcRawProbability} from '../api/_eval.ts'
import {loadBtcHistory, rangesAt, selectContract} from './btc-history.mjs'
import {btcDiagnostics, minuteSources} from './btc-evidence.mjs'

const weekWindow = ['week', '2026-12-11T12:00:00Z', 168]
const windows = [
  ['fresh', '2026-12-15T12:00:00Z', 96],
  ['dev',   '2026-12-17T00:00:00Z', 36],
  ['test',  '2026-12-17T19:00:00Z', 18],
]

const save = (file, value) => writeFile(file, JSON.stringify(value, null, 2) + '\n')
const twoSided = (bid, ask) => bid > 0 && bid < ask && ask < 1

// The history loader retains exact source responses. Use its timestamped bars
// and strike metadata, never reverse-engineer features from free text.
async function inputs(cache) {
  const sources = new Map(), markets = new Map()
  for (const name of await readdir(join(cache, 'raw'))) {
    if (!name.endsWith('.json.gz')) continue
    const {url, data} = JSON.parse(gunzipSync(await readFile(join(cache, 'raw', name))))
    if (!url.includes('/markets?')) {
      sources.set(url, data)
      continue
    }
    for (const m of data.markets) {
      const close = Date.parse(m.close_time)
      if (!markets.has(close)) markets.set(close, new Map())
      markets.get(close).set(m.ticker, m)
    }
  }
  return {sources, markets}
}

export function modelRow(row, m, bars) {
  const asOf = Date.parse(row.asOf)
  const minutes = (Date.parse(row.close) - asOf) / 60000
  const minute = btcMinuteFeatures(bars, asOf)
  if (!minute || !m || m.ticker !== row.ticker || m.strike_type !== 'between' ||
      !/sixty seconds.*BRTI/i.test(m.rules_primary) || !(Date.parse(m.open_time) <= asOf) ||
      Date.parse(m.close_time) !== Date.parse(row.close)) throw Error('Missing eligible inputs for ' + row.ticker)
  const features = {...minute, floor: Number(m.floor_strike), cap: Number(m.cap_strike), minutes}
  const raw = btcRawProbability(features)
  if (raw == null) throw Error('Invalid KXBTC model inputs for ' + row.ticker)
  return {...row, sources: [...row.sources, ...minuteSources(asOf / 1000)], features, raw}
}

// Preserve all five ranges for an independent screen, including one-sided
// quotes. Absent fields are null, never replaced with settlement-time prices.
function screenEvent(primary, listed, quotes) {
  const {asOf, close} = primary
  const {spot, minutes, realizedVariance, ewmaVariance} = primary.features
  const cutoff = Date.parse(asOf)/1000
  const price = value => value == null || !String(value).trim() || !Number.isFinite(Number(value)) ? null : Number(value)
  const ranges = rangesAt([...listed.values()], spot, cutoff).map(m => {
    const candle = quotes.find(q => q.market_ticker === m.ticker)?.candlesticks.find(c => c.end_period_ts === cutoff)
    if (!['yes','no'].includes(m.result) || !(Date.parse(m.settlement_ts) >= Date.parse(close)) ||
        !/sixty seconds.*BRTI/i.test(m.rules_primary)) throw Error('Invalid BRTI contract ' + m.ticker)
    return {
      ticker:m.ticker, floor:Number(m.floor_strike), cap:Number(m.cap_strike),
      bid:price(candle?.yes_bid?.close_dollars), ask:price(candle?.yes_ask?.close_dollars),
      settledAt:new Date(m.settlement_ts).toISOString(), outcome:Number(m.result === 'yes'),
    }
  })
  return {asOf, close, features:{spot, minutes, realizedVariance, ewmaVariance}, ranges}
}

// Sensitivity analysis: choose by distance to spot, without ranking by the
// old model's edge or any realized label. Restrict to the same five ranges.
function nearestRow(row, listed, sources, cb, bs) {
  const asOf = Date.parse(row.asOf) / 1000
  const close = Date.parse(row.close) / 1000
  const {spot} = btcMinuteFeatures(cb, asOf * 1000)
  const quotes = sources.get(row.sources[1]).markets
  for (const range of rangesAt([...listed.values()], spot, asOf)) {
    const selected = selectContract([range], quotes, spot, asOf, close)
    if (!selected || !twoSided(selected.yesBid, selected.yesAsk)) continue
    const {m, yesBid, yesAsk, model} = selected
    if (!['yes', 'no'].includes(m.result) || !(Date.parse(m.settlement_ts) >= close*1000)) {
      throw Error('Invalid settlement for ' + m.ticker)
    }
    const snapshot = {
      ...row, ticker: m.ticker, settledAt: new Date(m.settlement_ts).toISOString(),
      baseline: model.pPoint, yesBid, yesAsk,
      side: model.recommendedContracts ? 'yes' : null, quantity: model.recommendedContracts,
      outcome: Number(m.result === 'yes'),
      evidence: [
        row.evidence[0],
        `YES if final-minute average CF Benchmarks BRTI is $${m.floor_strike} through $${m.cap_strike}. Five minutes remain.`,
        row.evidence[2],
        ...btcDiagnostics({spot, asOf, floor: Number(m.floor_strike), cap: Number(m.cap_strike)}, cb, bs),
      ],
      sources: [row.sources[0].replace(encodeURIComponent(row.ticker), encodeURIComponent(m.ticker)), ...row.sources.slice(1)],
    }
    return modelRow(snapshot, m, cb)
  }
  return null
}

// The independent screen needs only Coinbase inputs. Request at most 240
// minute bars at a time, then restrict each event to its own preceding hour.
async function weekMinutes(cache, end, hours) {
  const until = Date.parse(end) / 1000 - 300
  const bars = new Map()
  for (let t = until - hours*3600; t < until; t += 4*3600) {
    const iso = seconds => new Date(seconds*1000).toISOString()
    const url = 'https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=60' +
      '&start=' + iso(t) + '&end=' + iso(Math.min(until, t + 4*3600) - 60)
    const file = join(cache, 'coinbase-' + t + '.json')
    let page
    try {
      page = JSON.parse(await readFile(file, 'utf8'))
      if (page.url !== url) throw Error('Invalid Coinbase cache entry')
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
      for (let attempt = 0; ; attempt++) {
        const res = await fetch(url, {signal:AbortSignal.timeout(30000), redirect:'error'})
        if (res.ok) {
          page = {url, data:await res.json()}
          await save(file, page)
          break
        }
        if (attempt >= 3 || (res.status !== 429 && res.status < 500)) throw Error('HTTP ' + res.status + ' ' + url)
        await wait(1000 * 2**attempt)
      }
    }
    for (const bar of page.data) {
      if (bar[0] >= t && bar[0] < Math.min(until, t + 4*3600)) bars.set(bar[0], bar)
    }
  }
  return asOf => Array.from({length:60}, (_,i) => bars.get(Date.parse(asOf)/1000 - 3600 + i*60))
}

export async function buildBtcModelRows(dir, {week = false, cacheDir} = {}) {
  await mkdir(dir, {recursive: true})
  const rows = [], nearest = [], audit = [], screen = []
  for (const [name, end, hours] of (week ? [weekWindow] : windows)) {
    const cache = (week && cacheDir) || join(dir, 'btc-' + name)
    const baseline = await loadBtcHistory(end, hours, cache, {rich:!week, skipEmpty:true})
    const {sources, markets} = await inputs(cache)
    const minutes = week ? await weekMinutes(cache, end, hours) : null
    const skipped = []
    const fiveMinuteSpot = new Map()
    if (week) for (const [url, bars] of sources) {
      if (url.includes('granularity=300')) for (const bar of bars) fiveMinuteSpot.set(bar[0]+300, bar[4])
    }
    const missingHours = JSON.parse(await readFile(join(cache, 'empty-hours.json'), 'utf8'))
    for (const row of baseline) {
      const listed = markets.get(Date.parse(row.close))
      const [cb, bs] = minutes ? [minutes(row.asOf)] :
        minuteSources(Date.parse(row.asOf)/1000).map(url => sources.get(url))
      const primary = modelRow(row, listed.get(row.ticker), cb)
      const event = screenEvent(primary, listed, sources.get(row.sources[1]).markets)
      if (week) {
        if (fiveMinuteSpot.get(Date.parse(row.asOf)/1000) !== event.features.spot) {
          throw Error('Inconsistent Coinbase minute and five-minute closes at ' + row.asOf)
        }
        if (!event.ranges.some(r => twoSided(r.bid, r.ask))) {
          skipped.push({close:row.close, reason:'No two-sided quote on any of the five ranges',
            quotes:event.ranges.map(({ticker,bid,ask}) => ({ticker,bid,ask}))})
          continue
        }
      }
      screen.push(event)
      if (twoSided(row.yesBid, row.yesAsk)) rows.push(primary)
      else skipped.push({ticker:row.ticker, reason:'No strict two-sided quote', yesBid:row.yesBid, yesAsk:row.yesAsk})
      if (name === 'fresh') {
        const sensitivity = nearestRow(row, listed, sources, cb, bs)
        if (sensitivity) nearest.push(sensitivity)
        else skipped.push({close:row.close, reason:'No two-sided nearby range for sensitivity analysis'})
      }
    }
    audit.push({name, end, hours, listed:baseline.length, missingHours, skipped})
  }
  if (week) {
    await writeFile(join(dir, 'btc-week.json'), JSON.stringify(screen) + '\n')
    await save(join(dir, 'btc-week-audit.json'), audit)
    console.error(screen.length, 'hourly screens,', rows.length, 'paired rows')
    return
  }
  await save(join(dir, 'btc.json'), rows)
  await save(join(dir, 'btc-nearest.json'), nearest)
  await save(join(dir, 'btc-audit.json'), audit)
  await writeFile(join(dir, 'btc-screen.json'), JSON.stringify(screen) + '\n')
  console.error(rows.length, 'baseline-selected rows and', nearest.length, 'new nearest-range rows')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [dir, flag, cacheDir] = process.argv.slice(2)
  if (!dir || (flag && flag !== '--week')) throw Error('Expected output-dir [--week [cache-dir]]')
  await buildBtcModelRows(dir, {week:flag === '--week', cacheDir})
}
