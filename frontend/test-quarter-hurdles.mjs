import test from 'node:test'
import assert from 'node:assert/strict'
import {comparable, priceHurdles} from './src/quarterHistory.ts'

const book = (yes, no, seconds = 300) => ({
  series: 'KXBTC15M', seconds, spread: Math.round((yes + no - 1) * 10000) / 100,
  favorite: no < .5 ? 'YES' : yes < .5 ? 'NO' : null,
  midpoint: (1 - no + yes) / 2,
  market: {open_time: '2026-12-21T01:45:00Z', yes_ask: yes.toFixed(4), no_ask: no.toFixed(4)},
})

test('each side uses its own ask, rounded fee and 0.5¢ slippage for one contract', () => {
  const pair = priceHurdles(book(.65, .36))
  assert.deepEqual(pair.YES, {ask: .65, feeCents: 2, breakEven: .675, required: .705})
  assert.deepEqual(pair.NO, {ask: .36, feeCents: 2, breakEven: .385, required: .415})
  const split = book(.18, .84)
  assert.deepEqual(priceHurdles(split).YES, {ask: .18, feeCents: 2, breakEven: .205, required: .235})
  assert.deepEqual(priceHurdles(split).NO, {ask: .84, feeCents: 1, breakEven: .855, required: .885})
  assert.equal(comparable(split).breakEven, priceHurdles(split).NO.breakEven)
  assert.equal(comparable(book(.65, .36)).breakEven, pair.YES.breakEven)
})

test('price requirements remain available without a favorite or a completed minute', () => {
  const tie = book(.51, .51)
  assert.equal(comparable(tie), null)
  assert.deepEqual(priceHurdles(tie).YES, priceHurdles(tie).NO)
  assert.equal(priceHurdles(tie).YES.required, .565)
  const early = book(.65, .36, 900)
  assert.equal(comparable(early), null)
  assert.deepEqual(priceHurdles(early), priceHurdles(book(.65, .36)))
})

test('the 3¢ target may require exactly 100%, never clamp an impossible target', () => {
  assert.equal(priceHurdles(book(.955, .055)).YES.required, 1)
  const pair = priceHurdles(book(.9551, .0549))
  assert.equal(pair.YES.breakEven, .9701)
  assert.equal(pair.YES.required, null)
  assert.equal(pair.NO.required, .0999)
  assert.deepEqual(priceHurdles(book(.02, .99)).NO, {ask: .99, feeCents: 1, breakEven: 1.005, required: null})
})

test('exclude final 30 seconds, spread over 3¢ and invalid paired asks', () => {
  assert.ok(priceHurdles(book(.66, .37, 31)))
  for (const row of [book(.66, .37, 30), book(.66, .37, 0), book(.66, .3701), book(.66, .34),
    book(.02, 1), book(.65, .34), {...book(.66, .37), spread: 1},
    ...[null, '0.66001', '6.6e-1'].map(yes_ask => ({...book(.66, .37), market: {yes_ask, no_ask: '0.37'}}))]) {
    assert.equal(priceHurdles(row), null)
    assert.equal(comparable(row), null)
  }
})
