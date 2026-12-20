import test from 'node:test';
import assert from 'node:assert/strict';
import { holdingClosed, holdingLive, holdingSnapshot } from './src/holdingMath.ts';

const now = Date.parse('2026-12-20T05:20:00Z');
const ticker = 'KXHIGHCHI-26DEC20-B45.5';
const iso = offset => new Date(now + offset).toISOString();
const book = () => ({ ticker, status: 'active', close_time: '2026-12-21T06:00:00Z',
  yes_bid: 0.37, yes_ask: 0.39, no_bid: 0.61, no_ask: 0.63, model_yes: 0.55 });
const data = () => ({ event: 'KXHIGHCHI-26DEC20', retrieved: iso(-10_000), quotes_fetched_at: iso(-10_000),
  climate_day: { start: '2026-12-20T06:00:00Z', end: '2026-12-21T06:00:00Z' },
  model: { over: false }, validation: { status: 'research_only' }, contracts: [book()] });
const evaluate = (snapshot, changes = {}) => holdingLive({ side: 'No', contracts: 8,
  cost: 2.5, payout: 8, ...snapshot, ...changes });
const snapshot = (d, changes = {}) => holdingSnapshot({ ticker, weather: true, data: d, now, ...changes });
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, `${a} != ${b}`);
function unavailable(s) {
  const values = evaluate(s);
  for (const key of ['sellPrice', 'buyPrice', 'worthNow', 'changeIfSold', 'ourChance', 'kalshiChance', 'expected', 'priceMove'])
    assert.equal(values[key], null, key);
  close(values.avgPaid, 2.5 / 8);
  close(values.profitIfWin, 5.5);
}

test('ended weather day cannot display a retained 100% forecast or zero liquidation value', () => {
  const d = data();
  d.model.over = true;
  d.climate_day.end = iso(-60_000);
  Object.assign(d.contracts[0], { yes_bid: 0, yes_ask: 1, no_bid: 0, no_ask: 1,
    model_yes: 0, holdReason: 'The climate day has ended.' });
  d.validation.status = 'validated';
  const s = snapshot(d); // no open-market listing for this holding
  assert.equal(s.state, 'pending_settlement');
  unavailable(s);
});

test('a fresh quote remains usable while the forecast is research only', () => {
  const s = snapshot(data());
  assert.equal(s.state, 'quoted');
  assert.equal(s.modelAvailable, false);
  const values = evaluate(s);
  assert.equal(values.ourChance, null);
  assert.equal(values.expected, null);
  close(values.kalshiChance, 0.62); // quote midpoint only, not a forecast
  close(values.sellPrice, 0.61);
  close(values.worthNow, 8 * 0.61);
});

test('an explicit validation result and fresh usable snapshot permit a model estimate', () => {
  const d = data();
  d.validation.status = 'validated';
  const s = snapshot(d);
  assert.equal(s.modelAvailable, true);
  close(evaluate(s).ourChance, 0.45);
  close(evaluate(s).expected, 0.45 * 8 - 2.5);
  close(evaluate(s, { side: 'Yes' }).ourChance, 0.55);
});

test('a hold reason withholds forecast values even after validation', () => {
  const d = data();
  d.validation.status = 'validated';
  d.contracts[0].holdReason = 'Waiting for a recent station reading and today’s high.';
  const s = snapshot(d);
  assert.equal(s.state, 'quoted');
  assert.equal(s.modelAvailable, false);
  assert.equal(evaluate(s).ourChance, null);
  assert.equal(evaluate(s).expected, null);
});

test('closed and finalized contracts cannot provide live held-position values', () => {
  for (const status of ['closed', 'determined', 'settled', 'finalized']) {
    const d = data();
    d.contracts[0].status = status;
    const s = snapshot(d);
    assert.equal(s.state, ['settled', 'finalized'].includes(status) ? 'closed' : 'pending_settlement');
    unavailable(s);
  }
});

test('elapsed close time gates quotes even when a source still says active', () => {
  const d = data();
  d.contracts[0].close_time = iso(-1);
  assert.equal(holdingClosed('active', iso(-1), now), true);
  assert.equal(holdingClosed('finalized', iso(3600_000), now), true);
  assert.equal(holdingClosed('active', iso(3600_000), now), false);
  unavailable(snapshot(d));
});

test('a failed refresh cannot silently reuse retained values', () => {
  const s = snapshot(data(), { error: 'Network failed' });
  assert.equal(s.state, 'unavailable');
  unavailable(s);
});

test('old or future-dated fetch timestamps cannot claim live values', () => {
  for (const age of [-90_000, 5001]) {
    const d = data();
    d.quotes_fetched_at = iso(age);
    unavailable(snapshot(d));
  }
});

test('zero, one-sided, crossed and contradictory quotes are unavailable, not zero dollars', () => {
  for (const bad of [
    { yes_bid: 0, yes_ask: 1, no_bid: 0, no_ask: 1 },
    { yes_bid: null },
    { yes_bid: 0.41, yes_ask: 0.39 },
    { no_bid: 0 },
    { no_bid: 0.1 },
    { yes_ask: 'not a price' },
  ]) {
    const d = data();
    Object.assign(d.contracts[0], bad);
    unavailable(snapshot(d));
  }
});

test('a fresh market quote is usable without a weather forecast; a stale one is not', () => {
  const market = { ...book(), fetched_at: iso(-10_000), is_stale: false };
  const s = snapshot(null, { market });
  assert.equal(s.state, 'quoted');
  assert.equal(s.modelAvailable, false);
  close(evaluate(s).sellPrice, 0.61);
  unavailable(snapshot(null, { market: { ...market, is_stale: true } }));
});

test('mismatched identity or fresh disagreeing price feeds cannot be merged', () => {
  const market = { ...book(), fetched_at: iso(-10_000), is_stale: false };
  unavailable(snapshot(data(), { market: { ...market, ticker: 'KXHIGHCHI-26DEC20-B47.5' } }));
  unavailable(snapshot(data(), { market: { ...market, yes_ask: 0.40, no_bid: 0.60 } }));
});

test('arithmetic rejects invalid probability and an explicit zero bid', () => {
  const s = snapshot(data());
  const result = evaluate(s, { noBid: 0, modelYes: 1.2, marketYes: -0.1 });
  assert.equal(result.sellPrice, null);
  assert.equal(result.worthNow, null);
  assert.equal(result.changeIfSold, null);
  assert.equal(result.ourChance, null);
  assert.equal(result.kalshiChance, null);
  assert.equal(result.expected, null);
});
