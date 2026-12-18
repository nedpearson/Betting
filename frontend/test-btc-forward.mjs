import test from 'node:test'
import assert from 'node:assert/strict'
import {captureBtc, settleBtc} from './scripts/btc-forward.mjs'

const closeISO = '2026-01-01T01:00:00.000Z'
const close = Date.parse(closeISO)/1000
const cutoff = close - 300
const iso = t => new Date(t*1000).toISOString()

function feeds(t, archived = false) {
  // The current quote, a better-looking strike opened too late, future candles,
  // and provider settlement fields must all stay out of the captured snapshot.
  const list = [45900,45700,46000,45600,45800,46100,45801].map(floor => ({
    ticker:'KXBTC-EXAMPLE-B'+floor, strike_type:'between',
    floor_strike:floor, cap_strike:floor+99.99,
    rules_primary:'Average of the sixty seconds of the Bitcoin Real-Time Index (BRTI)',
    created_time:iso(cutoff-3600), open_time:iso(floor === 45801 ? cutoff+1 : cutoff-3000),
    close_time:closeISO, status:'finalized', settlement_ts:iso(close+60),
    result:floor===45900 ? 'yes' : 'no', expiration_value:'45950.00',
    yes_bid_dollars:'0.98', yes_ask_dollars:'0.99',
  }))
  const cb = Array.from({length:60}, (_,i) => [cutoff-(60-i)*60,45800,45900,45855,45855,1])
  cb.push([cutoff,45800,70000,45855,69000,5])
  const candle = (end,bid,ask) => ({end_period_ts:end, yes_bid:{close_dollars:bid},yes_ask:{close_dollars:ask}})
  const quotes = list.map(m => ({market_ticker:m.ticker, candlesticks:[
    candle(cutoff+60,'0.97','0.98'), candle(cutoff-60,'0.01','0.02'), candle(cutoff,'0.20','0.21'),
  ]}))
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const u = new URL(url)
    assert.equal(opts.headers, undefined)
    assert.equal(opts.method, undefined)
    calls.push(u)
    if (u.hostname === 'api.exchange.coinbase.com') return Response.json(cb)
    assert.equal(u.hostname, 'external-api.kalshi.com')
    if (archived) {
      if (!u.pathname.includes('/historical/')) return Response.json({markets:[]})
      if (u.pathname.endsWith('/candlesticks')) {
        const ticker = u.pathname.split('/').at(-2)
        const match = quotes.find(q => q.market_ticker === ticker)
        return Response.json({candlesticks:match.candlesticks.map(c => ({
          end_period_ts:c.end_period_ts, yes_bid:{close:c.yes_bid.close_dollars}, yes_ask:{close:c.yes_ask.close_dollars},
        }))})
      }
      assert.equal(u.searchParams.get('event_ticker'), 'KXBTC-25DEC3120')
    }
    if (u.pathname.endsWith('/candlesticks')) return Response.json({markets:quotes})
    assert.ok(u.pathname.endsWith('/markets'))
    return Response.json({markets:list})
  })
  return {cb, list, quotes, calls}
}

test('capture uses five nearest ranges known by cutoff, exact completed bars, and no settlement fields', async t => {
  const {list, calls} = feeds(t)
  const row = await captureBtc(closeISO)
  assert.deepEqual(row, {
    asOf:iso(cutoff), close:closeISO,
    features:{spot:45855, realizedVariance:0, ewmaVariance:0, minutes:5},
    ranges:[45800,45900,45700,46000,45600].map(floor => ({
      ticker:'KXBTC-EXAMPLE-B'+floor, floor,cap:floor+99.99,bid:0.20,ask:0.21,
    })),
  })
  const coinbase = calls.find(u => u.hostname === 'api.exchange.coinbase.com')
  assert.equal(Date.parse(coinbase.searchParams.get('end')), (cutoff-60)*1000)
  const quotes = calls.find(u => u.pathname.endsWith('/candlesticks'))
  assert.equal(Number(quotes.searchParams.get('end_ts')), cutoff)
  list.forEach(m => {m.status='active'; m.result=''; m.yes_ask_dollars='0.01'})
  assert.deepEqual(await captureBtc(closeISO),row)
})

test('early or incomplete captures cannot silently use live or adjacent observations', async t => {
  const {calls, quotes, cb} = feeds(t)
  t.mock.method(Date,'now',() => (cutoff-1)*1000)
  await assert.rejects(captureBtc(closeISO), /cutoff/)
  await assert.rejects(captureBtc(iso(close-1)), /hourly/)
  assert.equal(calls.length,0)
  Date.now.mock.mockImplementation(() => (close+600)*1000)
  quotes.forEach(q => q.candlesticks.pop())
  await assert.rejects(captureBtc(closeISO), /two-sided/)
  cb.shift()
  await assert.rejects(captureBtc(closeISO), /Coinbase/)
})

test('settlement stays separate and pending until all original tickers finalize', async t => {
  const {list, calls} = feeds(t)
  const row = await captureBtc(closeISO)
  const before = structuredClone(row)
  const n = calls.length
  t.mock.method(Date,'now',() => (close-1)*1000)
  assert.equal(await settleBtc(row),null)
  assert.equal(calls.length,n)
  Date.now.mock.mockImplementation(() => (close+30)*1000)
  assert.equal(await settleBtc(row),null)
  Date.now.mock.mockImplementation(() => (close+120)*1000)
  list[0].status = 'determined'
  assert.equal(await settleBtc(row),null)
  list[0].status = 'finalized'
  assert.deepEqual(await settleBtc(row),{ranges:row.ranges.map(r => ({
    ticker:r.ticker,settledAt:iso(close+60),outcome:Number(r.floor===45900),
  }))})
  assert.deepEqual(row,before)
  list[0].floor_strike++
  await assert.rejects(settleBtc(row), /strike mismatch/)
  await assert.rejects(settleBtc({...row,ranges:Array(5).fill(row.ranges[0])}), /Invalid BTC/)
})

test('archive replay resolves New York event dates and historical dollar fields', async t => {
  const {calls} = feeds(t, true)
  const row = await captureBtc(closeISO)
  assert.equal(calls.filter(u => u.pathname.endsWith('/candlesticks')).length, 5)
  assert.ok(row.ranges.every(r => r.ask === 0.21 && r.bid === 0.20))
  assert.equal((await settleBtc(row)).ranges.length, 5)
})

test('ambiguous quotes and conflicting final labels are never accepted', async t => {
  const {list,quotes} = feeds(t)
  const row = await captureBtc(closeISO)
  quotes[0].candlesticks.push(quotes[0].candlesticks.at(-1))
  await assert.rejects(captureBtc(closeISO), /Duplicate KXBTC quote/)
  list[1].result = 'yes'
  await assert.rejects(settleBtc(row), /Conflicting KXBTC outcomes/)
})
