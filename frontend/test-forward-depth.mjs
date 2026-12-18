import test from 'node:test'
import assert from 'node:assert/strict'
import {captureDepth, supportedFill} from './scripts/forward-depth.mjs'

const ticker = 'KXHIGHNY-26DEC18-B42.5'
const now = Date.parse('2026-12-18T00:55:05.987Z')
const date = new Date(now).toUTCString()
const book = {yes_dollars:[['0.9500','267.99']], no_dollars:[['0.0400','0.99']]}
const response = (orderbook_fp = book, headers = {date}) => Response.json({orderbook_fp}, {headers})

test('read-only depth converts opposing bids to exact dollar asks and preserves fractional size', async t => {
  t.mock.method(Date, 'now', () => now)
  const get = t.mock.method(globalThis, 'fetch', async () => response())
  const depth = await captureDepth(ticker)
  assert.deepEqual(depth, {
    observedAt:new Date(now).toISOString(), yes:{ask:0.96,size:0.99}, no:{ask:0.05,size:267.99},
  })
  assert.equal(get.mock.callCount(), 1)
  const [url, options] = get.mock.calls[0].arguments
  assert.equal(url, 'https://external-api.kalshi.com/trade-api/v2/markets/' + ticker + '/orderbook?depth=1')
  assert.equal(options.method ?? 'GET', 'GET')
  assert.equal(options.cache, 'no-store')
  assert.equal(options.credentials, 'omit')
  assert.equal(options.redirect, 'error')
  assert.equal(options.headers, undefined)
  assert.equal(supportedFill(depth, 'yes', 0.97), false)
  assert.equal(supportedFill(depth, 'no', 0.0499), false)
  assert.equal(supportedFill(depth, 'no', 0.05), true)
  assert.equal(supportedFill(depth, 'no', 0.06), true)
})

test('empty sides are valid observations but cannot support a fill', async t => {
  t.mock.method(Date, 'now', () => now)
  const bids = {yes_dollars:[['0.7000','1.00']], no_dollars:[]}
  t.mock.method(globalThis, 'fetch', async () => response(bids))
  const one = await captureDepth(ticker)
  assert.equal(one.yes, null)
  assert.equal(supportedFill(one, 'yes', 0.99), false)
  assert.equal(supportedFill(one, 'no', 1 - 0.7), true)
  bids.yes_dollars = []
  assert.deepEqual(await captureDepth(ticker), {observedAt:new Date(now).toISOString(),yes:null,no:null})
})

test('stale, future, undated, cached and slow responses fail closed', async t => {
  let time = now
  t.mock.method(Date, 'now', () => time)
  const get = t.mock.method(globalThis, 'fetch')
  for (const headers of [{}, {date:'invalid'}, {date:new Date(now-6000).toUTCString()},
      {date:new Date(now+4000).toUTCString()}, {date,age:'3'}]) {
    get.mock.mockImplementation(async () => response(book, headers))
    assert.equal(await captureDepth(ticker), null)
  }
  get.mock.mockImplementation(async () => {
    time += 6000
    return response(book, {date:new Date(time).toUTCString()})
  })
  assert.equal(await captureDepth(ticker), null)
})

test('invalid requests, network errors, malformed data and crossed books cannot create fills', async t => {
  t.mock.method(Date, 'now', () => now)
  const get = t.mock.method(globalThis, 'fetch', async () => { throw Error('offline') })
  assert.equal(await captureDepth('../markets'), null)
  assert.equal(get.mock.callCount(), 0)
  assert.equal(await captureDepth(ticker), null)
  get.mock.mockImplementation(async () => new Response('', {status:429}))
  assert.equal(await captureDepth(ticker), null)
  get.mock.mockImplementation(async () => new Response('invalid JSON'))
  assert.equal(await captureDepth(ticker), null)
  for (const no_dollars of [null, undefined, [1], [['0.05','1']], [['0.09','1']],
      [['0.00100','1']], [['0.0000','2']], [['0.04','0']], [['0.04','NaN']], [['0.04',true]]]) {
    get.mock.mockImplementation(async () => response({...book, no_dollars}))
    assert.equal(await captureDepth(ticker), null)
  }
  for (const depth of [null, {}, {yes:{ask:0.2,size:Infinity}}, {yes:{ask:null,size:50}}]) {
    assert.equal(supportedFill(depth, 'yes', 0.22), false)
  }
  const valid = {no:{ask:0.1,size:1}}
  assert.equal(supportedFill(valid, 'no', 1-0.9), true)
  assert.equal(supportedFill(valid, 'bad', 0.15), false)
  assert.equal(supportedFill(valid, 'no', '0.15'), false)
})
