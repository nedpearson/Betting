import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Journal, end, iso, minute, slots, stop } from './scripts/forward-journal.mjs';
import { comparison, winnerStart } from './scripts/winner-paper.mjs';
import { dailyRecords } from './scripts/paper-days.mjs';

const hour = 60 * minute, day = 24 * hour;
const first = JSON.parse(readFileSync('scripts/sample/forward-first.json', 'utf8'));
const btc = slots.filter(s => s.domain === 'btc' && s.at >= winnerStart);

function lockBtc(journal, slot) {
  const row = { ...structuredClone(first.row), asOf: iso(slot.at), close: slot.close };
  for (const range of row.ranges.slice(1)) Object.assign(range, { bid: 0.2, ask: 0.3 });
  const depth = { observedAt: row.asOf, no: { ask: 0.41, size: 1 } };
  return journal.lock(slot, row, journal.evaluate(slot, row), depth, slot.at);
}

function expectDashboard(records, snapshot) {
  const { start, ...groups } = comparison(records, Date.parse(snapshot.end) - 1);
  for (const group of [groups.btc, groups.weather, groups.combined, ...Object.values(groups.cities)]) {
    for (const { paper } of Object.values(group.scores ?? {})) {
      delete paper.curve;
      paper.losses = paper.trades - paper.wins;
    }
  }
  assert.deepEqual(snapshot.cumulative, groups);
}

test('only closed days appear, with a 22-hour final collection day and three settlement days', () => {
  const j = new Journal();
  const late = lockBtc(j, btc.at(-1));
  j.append({ type: 'missed', id: btc.at(-2).id }, end);
  j.resolve(late, { outcome: 0, settledAt: late.row.close }, end + day);
  assert.deepEqual(dailyRecords(j.records, winnerStart + day - 1), []);
  assert.equal(dailyRecords(j.records, end - 1).length, 29);
  assert.equal(dailyRecords(j.records, stop - 1).length, 32);
  const days = dailyRecords(j.records, stop);
  assert.equal(days.length, 33);
  assert.deepEqual(days, dailyRecords(j.records, stop + day));
  assert.equal(days[29].phase, 'collection');
  assert.equal(days[29].start, iso(end - 22 * hour));
  assert.equal(days[29].end, iso(end));
  assert.equal(days[29].daily.btc.pending, 1);
  assert.equal(days[29].daily.btc.missed, 0);
  assert.equal(days[30].phase, 'settlement');
  assert.equal(days[30].daily.btc.pending, 1);
  assert.equal(days[30].daily.btc.missed, 1);
  assert.equal(days[31].daily.btc.settled, 1);
  assert.equal(days[32].daily.btc.pending, 0);
  assert.equal(days[32].daily.btc.scores, null);
  assert.equal(days[32].end, iso(stop));
  expectDashboard(j.records, days[32]);
});

test('late results stay on their recording day, without hindsight or changes to journal or earlier rows', () => {
  const j = new Journal();
  const old = j.lock(slots[0], first.row, j.evaluate(slots[0], first.row), null, Date.parse(first.recordedAt));
  j.resolve(old, { outcome: 0, settledAt: old.row.close }, winnerStart);
  const a = lockBtc(j, btc[0]), b = lockBtc(j, btc[1]);
  j.resolve(b, { outcome: 1, settledAt: b.row.close }, winnerStart + day - 1);
  const [snapshot] = dailyRecords(j.records, winnerStart + day);
  assert.equal(snapshot.journalDigest, j.records.at(-1).digest);
  assert.equal(snapshot.daily.btc.recorded, 2);
  assert.equal(snapshot.daily.btc.pending, 1);
  assert.equal(snapshot.daily.btc.settled, 1);
  assert.equal(snapshot.daily.btc.scores.winner.paper.losses, 1);
  assert.equal(snapshot.daily.btc.scores.prior.paper.roi, null);
  j.resolve(a, { outcome: 0, settledAt: a.row.close }, winnerStart + day);
  const before = structuredClone(j.records);
  const [one, two] = dailyRecords(j.records, winnerStart + 2 * day);
  assert.deepEqual(j.records, before);
  assert.deepEqual(one, snapshot);
  assert.equal(two.daily.btc.recorded, 0);
  assert.equal(two.daily.btc.pending, 0);
  assert.equal(two.daily.btc.settled, 1);
  assert.equal(two.daily.btc.scores.winner.paper.maxDrawdown, 0);
  const { accuracy, paper } = two.cumulative.btc.scores.winner;
  assert.equal(accuracy, 0.5);
  assert.deepEqual([paper.trades, paper.wins, paper.losses, paper.yesTrades, paper.noTrades], [2, 1, 1, 0, 2]);
  assert.deepEqual([paper.observed, paper.supported], [2, 2]);
  assert.equal(paper.maxDrawdown, 0.435);
  assert.equal(paper.netWithHalfCentSlippage, 0.13);
  assert.equal(paper.roi, 0.149425);
  assert.ok(!('curve' in paper));
  expectDashboard(j.records, one);
  expectDashboard(j.records, two);
});

test('city and market results use the same dated observations for all three models', t => {
  const j = new Journal();
  const entry = lockBtc(j, btc[0]);
  const chi = slots.find(s => s.city === 'chi');
  const sample = JSON.parse(readFileSync('scripts/sample/model-inputs.json', 'utf8')).weather
    .find(r => r.features.city === 'chi');
  const row = {
    ticker: 'KXHIGHCHI-26DEC18-B57.5', asOf: iso(chi.at), close: iso(chi.at + 26 * hour),
    features: { ...sample.features, run: iso(Date.parse(chi.date) - 6 * hour),
      priorRun: iso(Date.parse(chi.date) - 12 * hour),
      strike: { strike_type: 'between', floor_strike: 57, cap_strike: 58 } },
    yesBid: 0.2, yesAsk: 0.21,
  };
  const weather = j.lock(chi, row, j.evaluate(chi, row), null, chi.at);
  const lax = slots.find(s => s.city === 'lax');
  j.append({ type: 'missed', id: lax.id }, lax.deadline);
  const now = winnerStart + 2 * day;
  t.mock.method(Date, 'now', () => now);
  j.resolve(weather, { outcome: 0, settledAt: row.close, high: 55, highSettledAt: row.close }, now - 2);
  j.resolve(entry, { outcome: 1, settledAt: entry.row.close }, now - 1);
  const [one, two] = dailyRecords(j.records, now);
  assert.equal(one.daily.cities.chi.pending, 1);
  assert.equal(one.daily.cities.lax.missed, 1);
  assert.equal(one.daily.combined.pending, 2);
  assert.deepEqual(two.daily.cities.chi, two.daily.weather);
  assert.equal(two.daily.weather.scores.winner.paper.netWithHalfCentSlippage, 0.175);
  assert.equal(two.daily.combined.settled, 2);
  assert.equal(two.daily.combined.scores.winner.paper.netWithHalfCentSlippage, -0.26);
  assert.deepEqual(Object.keys(two.daily.combined.scores), ['prior', 'raw', 'winner']);
  expectDashboard(j.records, two);
});
