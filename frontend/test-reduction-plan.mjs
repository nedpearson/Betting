import assert from 'node:assert/strict';
import test from 'node:test';
import { priceReduction, protectedTrim } from './src/reductionPlan.ts';
import { positionOffset } from './src/positionOffset.ts';

const now = Date.parse('2026-01-08T15:00:00Z');
const at = ms => new Date(now + ms).toISOString();
const holding = { ticker: 'TEST-08JAN-B70', contracts: 10.8, payout: 10.8, side: 'No',
  cost: 5.1, realizedPnl: 1, fees: .12, costExcludesFees: true, verifiedAt: at(-1200), closeTime: new Date(at(60000)) };
const book = { ticker: holding.ticker, yes: [[.31, 1]], no: [[.65, 1.25], [.60, 1.5], [.39, 100]],
  fetched_at: at(-750), close_time: at(60000), feeRate: .07 };

test('trim only the unmatched NO quantity, preserving order, ties and hundredths', () => {
  assert.deepEqual(protectedTrim([70, 40, 20]), [30, 0, 0]);
  assert.deepEqual(protectedTrim([.29, .3, .29]), [0, .01, 0]);
  assert.deepEqual(protectedTrim([4, 8.55, 10, 8.55]), [0, 0, 1.45, 0]);
  assert.deepEqual(protectedTrim([4, 8.55, 10, 10]), [0, 0, 0, 0]);
  assert.deepEqual(protectedTrim([10]), [0]);
  assert.deepEqual(protectedTrim([]), []);
  for (const bad of [0, -1, .005, NaN, Infinity, '5', null, Number.MAX_SAFE_INTEGER])
    assert.deepEqual(protectedTrim([5, bad, 20]), [0, 0, 0]);
});

test('the trim preserves the minimum normal payout before adding its proceeds', () => {
  for (let a = 1; a <= 8; a++) for (let b = 1; b <= 8; b++) for (let c = 1; c <= 8; c++) {
    const holdings = [a, b, c];
    const sell = protectedTrim(holdings);
    const payout = amounts => amounts.reduce((sum, n) => sum + n, 0) - Math.max(...amounts);
    const left = holdings.map((q, index) => q - sell[index]);
    assert.equal(payout(left), payout(holdings));
    assert.deepEqual(protectedTrim(left), [0, 0, 0]);
  }
});

test('reprice only the target through the marginal level, net of multi-level fees', () => {
  const offer = priceReduction(holding, book, now, 2);
  assert.equal(offer.type, 'offer');
  assert.equal(offer.quantity, 2);
  assert.equal(offer.remaining, 8.8);
  assert.equal(offer.side, 'NO');
  assert.equal(offer.opposite, 'YES');
  assert.equal(offer.sellLimit, .60);
  assert.equal(offer.buyLimit, .40);
  assert.equal(offer.avgSell, .63125);
  assert.equal(offer.fee, .0326);
  assert.equal(offer.proceeds, 1.2299);
  assert.equal(offer.pnl, null);
  assert.equal(offer.at, now - 750);
  assert.equal(priceReduction(holding, book, now, 1.25).sellLimit, .65);
  assert.deepEqual(priceReduction(holding, book, now, 10.8), positionOffset(holding, book, now));
});

test('a thin YES book caps the sale at available depth and retains the unfilled target', () => {
  const h = { ...holding, side: 'Yes' };
  const thin = { ...book, yes: [[.3011, 1], [.275, .4]] };
  const partial = priceReduction(h, thin, now, 2.2);
  assert.equal(partial.type, 'offer');
  assert.equal(partial.quantity, 1.4);
  assert.equal(partial.remaining, 9.4);
  assert.equal(partial.pnl, null);
  assert.equal(partial.sellLimit, .275);
  assert.equal(partial.buyLimit, .725);
  const smaller = priceReduction(h, thin, now, .99);
  assert.equal(smaller.sellLimit, .3011);
  assert.equal(smaller.buyLimit, .6989);
  assert.equal(smaller.remaining, 9.81);
  assert.equal(smaller.pnl, null);
});

test('blocked quotes cannot be rescued by repricing a smaller amount', () => {
  for (const target of [0, -1, .005, 10.81, NaN, Infinity, '5', null])
    assert.equal(priceReduction(holding, book, now, target).type, 'blocked');
  for (const b of [undefined, null, { ...book, ticker: 'WRONG' }, { ...book, yes: [[.35, 1]] },
    { ...book, feeRate: null }, { ...book, no: [] }, { ...book, close_time: at(60001) },
    { ...book, fetched_at: at(-25000) }])
    assert.equal(priceReduction(holding, b, now, .5).type, 'blocked');
  for (const patch of [{ fees: null }, { cost: null }, { cost: 11 }, { payout: 1 }, { verifiedAt: at(-90000) }])
    assert.equal(priceReduction({ ...holding, ...patch }, book, now, .5).type, 'blocked');
  assert.equal(priceReduction(holding, book, now, .5, true).type, 'blocked');
  assert.equal(priceReduction(holding, book, now, .5, false, true).type, 'blocked');
  assert.equal(priceReduction(holding, { ...book, no: [[.0001, 100]] }, now, .01).type, 'blocked');
});
