import test from 'node:test';
import assert from 'node:assert/strict';
import { positionPlan } from './src/positionPlan.ts';

const now = Date.parse('2028-01-20T16:00:00Z');
const at = delta => new Date(now + delta).toISOString();
const west = 'KXHIGHLAX-28JAN21', east = 'KXHIGHNY-28JAN21';
function holding(event, bracket, contracts, bid = .5, side = 'No') {
  const outcomes = ['T37', 'B37.5', 'B39.5', 'B41.5', 'B43.5', 'T44'].map(s => event + '-' + s);
  const ticker = outcomes[bracket];
  return {
    position: { ticker, side, contracts, payout: contracts, cost: contracts / 2, fees: .01,
      realizedPnl: 0, costExcludesFees: true, verifiedAt: at(0), closeTime: new Date(at(60000)) },
    closed: false, resting: false,
    book: { ticker, group: { event, outcomes }, fetched_at: at(-500), close_time: at(60000),
      feeRate: .07, yes: [], no: [], [side.toLowerCase()]: [[bid, 20]] },
  };
}
const pending = { ...holding('KXHIGHCHI-28JAN19', 3, 1.5), closed: true, book: null };
const actions = plan => plan.steps.map(s => s.action);

test('protect keeps the matched NO sides, trims only excess in each city and counts closed exposure', () => {
  const rows = [holding(west, 1, 8.25), holding(east, 1, 3), pending,
    holding(west, 2, 6.25), holding(east, 2, 4.25, .6)];
  const plan = positionPlan(rows, now);
  assert.deepEqual(actions(plan), ['SELL', 'HOLD', 'CLOSED', 'HOLD', 'SELL']);
  assert.equal(plan.boundsOnly, false);
  assert.deepEqual(plan.before, { worst: -2.425, best: 11.575, proceeds: 0, fees: 0,
    pending: 1, bestIfPendingLose: 10.075 });
  assert.deepEqual(plan.after, { worst: -.731, best: 10.019, proceeds: 1.694, fees: .056,
    pending: 1, bestIfPendingLose: 8.519 });
  const sales = plan.steps.flatMap(s => s.sale ? [s.sale] : []);
  assert.deepEqual(sales.map(s => [s.side, s.quantity, s.remaining, s.sellLimit, s.opposite, s.buyLimit]),
    [['NO', 2, 6.25, .5, 'YES', .5], ['NO', 1.25, 3, .6, 'YES', .4]]);
  assert.ok(plan.steps.every(s => s.reason.trim()));
});

test('a shallow book reduces the recommended trim, while equal-sized NO brackets are left intact', () => {
  const a = holding(west, 1, 8.25), b = holding(west, 2, 6.25);
  a.book.no = [[.51, .45], [.5, .1]];
  const { steps, before, after } = positionPlan([a, b], now, 'protect');
  assert.equal(steps[0].target, 2);
  assert.equal(steps[0].sale.quantity, .55);
  assert.equal(steps[0].sale.remaining, 7.7);
  assert.equal(steps[0].sale.sellLimit, .5);
  assert.equal(+(after.worst - before.worst).toFixed(4), steps[0].sale.proceeds);
  const tied = positionPlan([holding(west, 1, 6.25), b], now);
  assert.deepEqual(actions(tied), ['HOLD', 'HOLD']);
  assert.deepEqual(tied.before, tied.after);
  assert.deepEqual(tied.atLimits, tied.before);
  const singlePrice = positionPlan([b], now, 'exit');
  assert.deepEqual(singlePrice.atLimits, singlePrice.after);
});

test('sell limits reprice just the protected size and preserve linked and pending outcomes', () => {
  const a = holding(west, 1, 8.25), b = holding(west, 2, 6.25);
  a.book.no = [[.60, 1.25], [.50, 5], [.45, 10]];
  const plan = positionPlan([a, b, pending], now);
  assert.equal(plan.steps[0].sale.quantity, 2);
  assert.equal(plan.steps[0].sale.sellLimit, .5);
  assert.equal(plan.after.proceeds, 1.0908);
  assert.deepEqual(plan.atLimits, { worst: -.815, best: 6.935, proceeds: .965, fees: .035,
    pending: 1, bestIfPendingLose: 5.435 });
  assert.ok(plan.atLimits.worst >= plan.before.worst && plan.atLimits.worst < plan.after.worst);
  assert.deepEqual(a.book.no, [[.60, 1.25], [.50, 5], [.45, 10]]);
});

test('a full fill at the permitted minimum can reverse the sign of a quoted exit', () => {
  const h = holding(west, 1, 10, .5, 'Yes');
  h.book.yes = [[.9, 9], [.1, 1]];
  const plan = positionPlan([h], now, 'exit');
  assert.equal(plan.after.worst, 3.127);
  assert.deepEqual(plan.atLimits, { worst: -4.073, best: -4.073, proceeds: .937, fees: .063,
    pending: 0, bestIfPendingLose: null });
});

test('value takes only profitable marginal YES depth, even if the next gross bid beats the forecast', () => {
  const h = holding(west, 1, 3, .7, 'Yes');
  h.book.yes = [[.7, 1.2], [.6, 1.3], [.59, 2]];
  h.settlement = { chance: .58, expected: .23 };
  const plan = positionPlan([h], now, 'value');
  const { sale, target } = plan.steps[0];
  assert.deepEqual(actions(plan), ['SELL']);
  assert.equal(target, 2.5);
  assert.deepEqual([sale.side, sale.quantity, sale.remaining, sale.sellLimit, sale.opposite, sale.buyLimit],
    ['YES', 2.5, .5, .6, 'NO', .4]);
  assert.deepEqual(plan.after, { worst: .0705, best: .5705, proceeds: 1.5805, fees: .0395,
    pending: 0, bestIfPendingLose: null });
  assert.deepEqual(plan.atLimits, { worst: -.052, best: .448, proceeds: 1.458, fees: .042,
    pending: 0, bestIfPendingLose: null });
});

test('value needs a usable forecast and a strict advantage after fees and rounding', () => {
  const h = holding(east, 2, 3);
  for (const settlement of [null, { chance: .3, expected: null }, { chance: NaN, expected: 0 }]) {
    assert.deepEqual(actions(positionPlan([{ ...h, settlement }], now, 'value')), ['WAIT']);
  }
  h.settlement = { chance: .4825, expected: -.0625 };
  assert.deepEqual(actions(positionPlan([h], now, 'value')), ['HOLD']);
  // A 0.01-contract fill would round its $0.004825 net down to $0.0048.
  h.book.no = [[.5, .01]];
  h.settlement = { chance: .481, expected: -.067 };
  assert.deepEqual(actions(positionPlan([h], now, 'value')), ['HOLD']);
});

test('exit prices every available share regardless of forecast and keeps pending and unfilled payouts', () => {
  const h = holding(west, 1, 3);
  h.book.no = [[.6, 1], [.5, 1]];
  h.book.feeRate = 0;
  h.settlement = { chance: 1, expected: 1.49 };
  const plan = positionPlan([h, pending], now, 'exit');
  assert.deepEqual(actions(plan), ['SELL', 'CLOSED']);
  const step = plan.steps[0];
  assert.deepEqual([step.target, step.sale.quantity, step.sale.remaining, step.sale.sellLimit], [3, 2, 1, .5]);
  assert.deepEqual(plan.after, { worst: -1.17, best: 1.33, proceeds: 1.1, fees: 0,
    pending: 1, bestIfPendingLose: -.17 });
  assert.deepEqual(plan.atLimits, { worst: -1.27, best: 1.23, proceeds: 1, fees: 0,
    pending: 1, bestIfPendingLose: -.27 });
  const full = positionPlan([holding(east, 2, 2)], now, 'exit');
  assert.equal(full.after.worst, full.after.best);
  assert.equal(full.after.best, -.045);
});

test('missing or stale sibling data loses hedge credit and cannot trigger a protected trim', () => {
  const a = holding(west, 1, 8), b = holding(west, 2, 6);
  for (const patch of [{ group: undefined }, { ticker: a.position.ticker }, { fetched_at: at(-25000) },
    { fetched_at: at(5001) }, { close_time: at(0) }, { close_time: at(60001) }]) {
    const plan = positionPlan([a, { ...b, book: { ...b.book, ...patch } }], now);
    assert.deepEqual(actions(plan), ['WAIT', 'WAIT']);
    assert.equal(plan.boundsOnly, true);
    assert.deepEqual(plan.before, plan.after);
    assert.equal(plan.before.worst, -7.02);
  }
});

test('orders block the whole event, mixed sides do not auto-trim, invalid account rows suppress totals', () => {
  const a = holding(west, 1, 8), b = holding(west, 2, 6);
  for (const mode of ['protect', 'value', 'exit']) {
    assert.deepEqual(actions(positionPlan([a, { ...b, resting: true }], now, mode)), ['WAIT', 'WAIT']);
    assert.equal(positionPlan([a, a], now, mode), null);
    assert.equal(positionPlan([a, b], now + 90000, mode), null);
  }
  assert.deepEqual(actions(positionPlan([a, holding(west, 2, 6, .5, 'Yes')], now)), ['WAIT', 'WAIT']);
  assert.equal(positionPlan([], now), null);
  b.book.group.outcomes[0] = west + '-T36';
  assert.equal(positionPlan([a, b], now), null);
});
