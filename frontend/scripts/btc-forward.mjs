// Public-only KXBTC capture. Selection is independent of any settlement data.
// Coinbase labels candles by START. Kalshi labels them by END.
import {setTimeout as wait} from 'node:timers/promises'
import {btcMinuteFeatures} from '../api/_eval.ts'
import {rangesAt} from './btc-history.mjs'
import {minuteSources} from './btc-evidence.mjs'

const api = 'https://external-api.kalshi.com/trade-api/v2'
const iso = seconds => new Date(seconds * 1000).toISOString()

function timing(closeISO) {
  const close = Date.parse(closeISO) / 1000
  if (typeof closeISO !== 'string' || !Number.isInteger(close) || close % 3600 !== 0) {
    throw Error('Expected an hourly BTC close')
  }
  return {close, cutoff:close - 300}
}

async function get(url) {
  for (let attempt = 0; ; attempt++) {
    let res
    try {
      res = await fetch(url, {cache:'no-store', redirect:'error', signal:AbortSignal.timeout(10000)})
    } catch (e) {
      if (attempt >= 2 || !(e.name === 'TimeoutError' || e instanceof TypeError)) throw e
      await wait(1000 * 2 ** attempt)
      continue
    }
    if (res.ok) return res.json()
    if (attempt >= 2 || (res.status !== 429 && res.status < 500)) throw Error('Public BTC feed HTTP ' + res.status)
    await wait(1000 * 2 ** attempt)
  }
}

// Neither current status nor settlement is a listing filter. The same identity
// lookup works in the open market, after close and on historical replay.
async function listings(close) {
  let page = await get(api + '/markets?series_ticker=KXBTC&limit=1000' +
    '&min_close_ts=' + (close-1) + '&max_close_ts=' + (close+1))
  const archived = page?.markets?.length === 0 && !page.cursor && close*1000 <= Date.now()
  if (archived) {
    // Historical listings use New York event IDs, not close-time filters.
    // Always match the exact UTC close as well, including around DST changes.
    const fmt = new Intl.DateTimeFormat('en-US', {timeZone:'America/New_York', hourCycle:'h23',
      year:'2-digit', month:'short', day:'2-digit', hour:'2-digit'})
    const d = Object.fromEntries(fmt.formatToParts(close*1000).map(p => [p.type, p.value]))
    const event = 'KXBTC-' + d.year + d.month.toUpperCase() + d.day + d.hour
    page = await get(api + '/historical/markets?limit=1000&event_ticker=' + encodeURIComponent(event))
  }
  if (!Array.isArray(page?.markets) || page.cursor) throw Error('Incomplete KXBTC listing')
  const markets = page.markets.filter(m => Date.parse(m.close_time) === close * 1000 &&
    /^KXBTC-/.test(m.ticker) && /sixty seconds.*BRTI/i.test(m.rules_primary))
  if (new Set(markets.map(m => m.ticker)).size !== markets.length) throw Error('Duplicate KXBTC ticker')
  return {markets, archived}
}

async function candlesAt(selected, cutoff, archived) {
  const query = 'start_ts=' + (cutoff-60) + '&end_ts=' + cutoff + '&period_interval=1'
  if (archived) {
    return Promise.all(selected.map(async m => {
      const page = await get(api + '/historical/markets/' + encodeURIComponent(m.ticker) + '/candlesticks?' + query)
      return {market_ticker:m.ticker, candlesticks:page.candlesticks}
    }))
  }
  const tickers = selected.map(m => encodeURIComponent(m.ticker)).join(',')
  const page = await get(api + '/markets/candlesticks?market_tickers=' + tickers + '&' + query)
  return page.markets
}

function price(value) {
  if (value == null || !String(value).trim()) return null
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+(\.\d+)?$/.test(value))) {
    throw Error('Invalid KXBTC quote')
  }
  const n = Number(value)
  if (!(n >= 0 && n <= 1)) throw Error('Invalid KXBTC quote')
  return n
}

export async function captureBtc(closeISO) {
  const {close, cutoff} = timing(closeISO)
  if (Date.now() < cutoff*1000) throw Error('BTC cutoff has not been reached')
  const [{markets, archived}, bars] = await Promise.all([listings(close), get(minuteSources(cutoff)[0])])
  const inputs = btcMinuteFeatures(bars, cutoff*1000)
  if (!inputs) throw Error('Missing completed Coinbase BTC minute bars')
  const selected = rangesAt(markets, inputs.spot, cutoff)
  if (selected.length !== 5 || selected.some(m => !Number.isFinite(Number(m.cap_strike))) ||
      new Set(selected.map(m => m.ticker.split('-').slice(0,2).join('-'))).size !== 1) {
    throw Error('Missing five distinct KXBTC ranges')
  }
  const quotes = await candlesAt(selected, cutoff, archived)
  if (!Array.isArray(quotes) || new Set(quotes.map(q => q.market_ticker)).size !== quotes.length) {
    throw Error('Invalid KXBTC quote set')
  }
  // Archived candles call the same dollar-denominated field "close".
  const field = archived ? 'close' : 'close_dollars'
  const ranges = selected.map(m => {
    const candles = quotes.find(q => q.market_ticker === m.ticker)?.candlesticks ?? []
    const atCutoff = candles.filter(c => c.end_period_ts === cutoff)
    if (atCutoff.length > 1) throw Error('Duplicate KXBTC quote at cutoff')
    const [candle] = atCutoff
    return {
      ticker:m.ticker, floor:Number(m.floor_strike), cap:Number(m.cap_strike),
      bid:price(candle?.yes_bid?.[field]), ask:price(candle?.yes_ask?.[field]),
    }
  })
  if (!ranges.some(r => r.bid > 0 && r.bid < r.ask && r.ask < 1)) {
    throw Error('No two-sided KXBTC quote at cutoff')
  }
  return {asOf:iso(cutoff), close:iso(close), features:{...inputs, minutes:5}, ranges}
}

// Resolve the exact captured strikes. Never select a replacement range or
// infer a missing outcome from spot, quoted prices, or another result.
export async function settleBtc(row) {
  const {close, cutoff} = timing(row.close)
  if (Date.parse(row.asOf) !== cutoff*1000 || row.ranges?.length !== 5 ||
      new Set(row.ranges.map(r => r.ticker)).size !== 5) throw Error('Invalid BTC capture')
  if (Date.now() < close*1000) return null
  const {markets} = await listings(close)
  const ranges = []
  for (const {ticker,floor,cap} of row.ranges) {
    const m = markets.find(x => x.ticker === ticker)
    if (!m || m.status !== 'finalized') return null
    if (Number(m.floor_strike) !== floor || Number(m.cap_strike) !== cap || m.strike_type !== 'between') {
      throw Error('KXBTC strike mismatch')
    }
    const ts = Date.parse(m.settlement_ts)
    if (!['yes','no'].includes(m.result) || !(ts >= close*1000 && ts <= Date.now())) return null
    ranges.push({ticker, settledAt:new Date(ts).toISOString(), outcome:Number(m.result === 'yes')})
  }
  if (ranges.filter(r => r.outcome).length > 1) throw Error('Conflicting KXBTC outcomes')
  return {ranges}
}
