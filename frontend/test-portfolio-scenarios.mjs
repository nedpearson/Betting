import test from 'node:test';
import assert from 'node:assert/strict';
import { scenarioRange } from './src/portfolioScenarios.ts';
import { priceExit } from './src/weatherExit.ts';

const now = Date.parse('2028-01-20T14:00:00Z');
const at = delta => new Date(now + delta).toISOString();
const group = { event: 'CITY-28JAN21', outcomes: ['T37','B37.5','B39.5','B41.5','B43.5','T44'].map(s => 'CITY-28JAN21-' + s) };
const bet = (ticker, contracts, side = 'No', props = {}) => ({
  position: { ticker, side, contracts, payout: contracts, cost: 0, realizedPnl: 0, fees: 0,
    costExcludesFees: true, verifiedAt: at(0), ...props }, closed: false,
});
const larger = { ...bet(group.outcomes[1], 10.25, 'No', { cost: 6.1234, fees: .125, realizedPnl: -.0021 }), group };
const smaller = { ...bet(group.outcomes[2], 6.08, 'No', { cost: 3.21, fees: .0402, realizedPnl: .0007 }), group };
const pending = { ...bet('PENDING', 2.09, 'Yes', { cost: 1.001, fees: .002, realizedPnl: .003 }), closed: true };
const sale = { quantity: 4.17, proceeds: 2.012, fee: .073 };

test('a losing NO cannot cost both brackets, and an unheld winner can pay both', () => {
  assert.deepEqual(scenarioRange([larger, smaller, pending], now), {
    worst: -4.42, best: 7.92, pending: 1, bestIfPendingLose: 5.83, proceeds: 0, fees: 0,
  });
});

test('partial sale increases the floor by net cash and removes only the sold payout', () => {
  const trimmed = { ...larger, sale, group: { ...group, outcomes: [...group.outcomes].reverse() } };
  assert.deepEqual(scenarioRange([trimmed, smaller, pending], now), {
    worst: -2.408, best: 5.762, pending: 1, bestIfPendingLose: 3.672, proceeds: 2.012, fees: .073,
  });
});

test('full exit uses priceExit net proceeds and fractional fees without subtracting any fee twice', () => {
  const rows = [larger, smaller].map(row => {
    const { ticker, contracts } = row.position;
    const quote = priceExit(row.position, { ticker, no: [[.5011, 12]], yes: [],
      feeRate: .07, fetched_at: at(-1000), close_time: at(60000) }, now);
    return { ...row, sale: { ...quote, quantity: contracts } };
  });
  const exit = scenarioRange(rows, now);
  const net = rows.reduce((s, row) => s + Math.round(row.sale.proceeds * 10000), 0) / 10000;
  assert.deepEqual(exit, { best: +(-9.5 + net).toFixed(4), worst: +(-9.5 + net).toFixed(4),
    pending: 0, bestIfPendingLose: null, proceeds: net, fees: +(16.33 * .5011 - net).toFixed(6) });
  assert.equal(scenarioRange([...rows, pending], now).bestIfPendingLose, +(exit.worst - 1).toFixed(4));
});

test('one event settling exactly once matches explicit enumeration of every YES/NO/absent combination', () => {
  const ladder = { event: 'TEST', outcomes: ['TEST-A','TEST-B','TEST-C'] };
  for (let code = 1; code < 27; code++) {
    const rows = ladder.outcomes.flatMap((ticker, i) => {
      const state = Math.floor(code / (3 ** i)) % 3;
      return state ? [{ ...bet(ticker, i + 2, state === 1 ? 'Yes' : 'No'), group: ladder }] : [];
    });
    const payouts = ladder.outcomes.map(winner => rows.reduce((s, { position: p }) =>
      s + ((p.side === 'No' ? winner !== p.ticker : winner === p.ticker) ? p.contracts : 0), 0));
    const result = scenarioRange(rows, now);
    assert.equal(result.worst, Math.min(...payouts));
    assert.equal(result.best, Math.max(...payouts));
  }
});

test('pending-loss case respects sibling settlements and suppresses impossible conditions', () => {
  const closed = { ...larger, closed: true };
  assert.equal(scenarioRange([closed, smaller], now).bestIfPendingLose, -3.42);
  const result = scenarioRange([closed, { ...smaller, closed: true }], now);
  assert.equal(result.pending, 2);
  assert.equal(result.bestIfPendingLose, null);
});

test('separate events and standalone binaries add their extrema at account precision', () => {
  const other = { event: 'OTHER', outcomes: ['OTHER-A','OTHER-B'] };
  const rows = [larger, smaller, ...other.outcomes.map(t => ({ ...bet(t, 3, 'Yes'), group: other })),
    bet('ALONE', .03, 'Yes', { cost: .0101 }), bet('SECOND', .02, 'No', { fees: .0002 })];
  assert.deepEqual(scenarioRange(rows, now), { worst: -.4303, best: 9.8697, proceeds: 0, fees: 0,
    pending: 0, bestIfPendingLose: null });
});

test('invalid, incomplete or stale account data does not silently drop a row', () => {
  assert.equal(scenarioRange([], now), null);
  assert.equal(scenarioRange([larger, smaller], now + 90000), null);
  assert.equal(scenarioRange([larger, larger], now), null);
  for (const patch of [{ ticker: '' }, { fees: null }, { cost: .00001 }, { realizedPnl: NaN },
    { contracts: 6.081, payout: 6.081 }, { payout: 7 }, { costExcludesFees: false }, { side: null }])
    assert.equal(scenarioRange([larger, { ...smaller, position: { ...smaller.position, ...patch } }], now), null);
});

test('conflicting, duplicate, missing or foreign event terms cannot create hedge credit', () => {
  for (const bad of [undefined, { ...group, event: 'WRONG' }, { ...group, outcomes: group.outcomes.slice(2) },
    { ...group, outcomes: [...group.outcomes, group.outcomes[0]] }, { ...group, outcomes: [group.outcomes[2]] },
    { ...group, outcomes: [group.outcomes[2], 'WRONG-T1'] }, { ...group, outcomes: group.outcomes.slice(3) }]) {
    assert.equal(scenarioRange([larger, { ...smaller, group: bad }], now), null);
    assert.equal(scenarioRange([{ ...smaller, group: bad }, larger], now), null);
  }
});

test('reject impossible, over-precise and closed-market sales', () => {
  assert.equal(scenarioRange([{ ...larger, closed: true, sale }], now), null);
  for (const patch of [{ quantity: 0 }, { quantity: 4.171 }, { quantity: 10.26 }, { proceeds: 4.1 },
    { proceeds: NaN }, { proceeds: -.01 }, { proceeds: 2.01201 }, { fee: .1234567 }, { fee: -.01 }])
    assert.equal(scenarioRange([{ ...larger, sale: { ...sale, ...patch } }], now), null);
});
