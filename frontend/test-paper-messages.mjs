import test from 'node:test';
import assert from 'node:assert/strict';
import { paperMessage } from './scripts/paper-messages.mjs';

const ticker = 'KXBTC-26DEC1721-B45150';
const entry = {
  ticker, recordedAt: '2026-12-18T01:55:05.000Z',
  row: {
    features: {}, asOf: '2026-12-18T01:55:00.000Z', close: '2026-12-18T02:00:00.000Z',
    ranges: [{ ticker: 'another', floor: 45000, cap: 45099.99 }, { ticker, floor: 45100, cap: 45199.99 }],
  },
  probs: { winner: 0.26982 }, sides: { winner: 'no', prior: null, raw: 'yes' },
  yesBid: 0.59, yesAsk: 0.6,
};
const weather = {
  ...entry, ticker: 'KXHIGHCHI-26DEC18-B57.5', recordedAt: '2026-12-18T05:00:05.000Z',
  row: {
    asOf: '2026-12-18T05:00:00.000Z', close: '2026-12-19T06:00:00.000Z',
    features: { city: 'chi', strike: { strike_type: 'between', floor_strike: 57, cap_strike: 58 } },
  },
  probs: { winner: 0.85 }, sides: { winner: 'yes', prior: 'yes', raw: 'no' },
  yesBid: 0.201, yesAsk: 0.2167,
};

test('Bitcoin entry shows the matched range, NO probability, quote and total with no pending loss', () => {
  const { title, message } = paperMessage(entry);
  assert.match(title, /^[ -~]+$/);
  assert.match(title, /Bitcoin paper entry/);
  assert.ok(message.includes('$45,100.00 to $45,199.99'));
  assert.ok(message.includes('NO (73.02%)'));
  assert.ok(message.includes('$0.41 + $0.02 fee + $0.005 slippage = $0.435'));
  assert.ok(message.includes('Current skip · Revised YES'));
  assert.match(message, /Dec 17, 7:55 PM CST.*Dec 17, 8:00 PM CST/);
  assert.ok(message.includes('Profit pending'));
  assert.ok(message.endsWith(ticker));
  assert.doesNotMatch(message, /Net |ahead|behind/);
});

test('a delayed Bitcoin settlement retains the original quote and distinguishes a skip from a loss', () => {
  const { title, message } = paperMessage(entry, { outcome: 0, settledAt: '2026-12-18T04:15:00Z' });
  assert.match(title, /^[ -~]+$/);
  assert.ok(title.includes('+$0.565'));
  assert.ok(message.includes('Settled NO · Dec 17, 10:15 PM CST'));
  assert.ok(message.includes('Current skip $0.00 · Winner + value $0.565 ahead'));
  assert.ok(message.includes('Revised YES -$0.625 · Winner + value $1.19 ahead'));
  assert.doesNotMatch(message, /pending/);
});

test('weather climate date is independent of Central time and fine price ticks are retained', () => {
  const { message } = paperMessage(weather);
  assert.ok(message.includes('Chicago (Midway) · 2026-12-18 high 57 to 58°F'));
  assert.ok(message.includes('YES (85.00%)'));
  assert.ok(message.includes('Entered Dec 17, 11:00 PM CST'));
  assert.ok(message.includes('$0.2167 + $0.02 fee + $0.005 slippage = $0.2417'));
  const settled = paperMessage(weather, { outcome: 0, high: 56, settledAt: '2026-12-19T14:55:00Z' });
  assert.match(settled.title, /^[ -~]+$/);
  assert.ok(settled.message.includes('Settled NO · High 56°F'));
  assert.ok(settled.message.includes('Net -$0.2417'));
  assert.ok(settled.message.includes('Current YES -$0.2417 · tied'));
  assert.ok(settled.message.includes('Revised NO +$0.176 · Winner + value $0.4177 behind'));
});

test('weather tail conditions use the exclusive bound and NO uses the opposing YES bid', () => {
  const e = structuredClone(weather);
  e.sides.winner = 'no';
  e.probs.winner = 0.04;
  e.row.features.strike = { strike_type: 'less', cap_strike: 57 };
  const msg = paperMessage(e).message;
  assert.match(msg, /high below 57°F/);
  assert.ok(msg.includes('NO (96.00%)'));
  assert.ok(msg.includes('$0.799 + $0.02 fee + $0.005 slippage = $0.824'));
  e.row.features.strike = { strike_type: 'greater', floor_strike: 58 };
  assert.match(paperMessage(e).message, /high above 58°F/);
});

test('no paper alert for a skipped winner decision or unverified outcome', () => {
  assert.throws(() => paperMessage({ ...entry, sides: { ...entry.sides, winner: null } }), /No Winner/);
  assert.throws(() => paperMessage(entry, { outcome: null }), /Invalid paper settlement/);
});
