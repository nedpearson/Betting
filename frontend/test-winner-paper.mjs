import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { paper } from './scripts/astra-backtest.mjs';
import { run } from './scripts/model-backtest.mjs';
import { Journal, iso, minute, slots } from './scripts/forward-journal.mjs';
import { loadJournal } from './scripts/forward-test.mjs';
import { comparison, winnerSide, winnerStart } from './scripts/winner-paper.mjs';
import { schedule } from './scripts/weather-history.mjs';
import { CITIES } from './src/weatherOdds.ts';

const first = JSON.parse(readFileSync('scripts/sample/forward-first.json', 'utf8'));
const btc = slots.filter(s => s.domain === 'btc' && s.at >= winnerStart);
const hour = 60 * minute;

test('Bitcoin chooses either favorite only at a qualifying quote, using the opposing bid for NO', () => {
  const side = (prior, yesBid, yesAsk) => winnerSide({
    probs:{prior, raw:1-prior}, sides:{prior:null}, yesBid, yesAsk,
  });
  assert.equal(side(0.8, 0.39, 0.40), 'yes');
  assert.equal(side(0.2, 0.60, 0.61), 'no');
  assert.equal(side(0.2, 0.21, 0.61), null);
  assert.equal(side(0.8, 0.39, 0.79), null);
  assert.equal(side(0.5, 0.20, 0.21), null);
  assert.equal(side(0.5, 0.79, 0.80), null);
  assert.equal(side(first.p.prior, first.yesBid, first.yesAsk), null);
});

test('weather keeps only an existing rolling signal on the strictly more likely side', () => {
  const side = (p, pick) => winnerSide({
    probs:{prior:1-p, raw:1-p, rolling:p}, sides:{rolling:pick}, yesBid:0.49, yesAsk:0.51,
  });
  assert.equal(side(0.8, 'yes'), 'yes');
  assert.equal(side(0.2, 'no'), 'no');
  assert.equal(side(0.8, null), null);
  assert.equal(side(0.8, 'no'), null);
  assert.equal(side(0.2, 'yes'), null);
  assert.equal(side(0.5, 'yes'), null);
  assert.equal(side(0.5, 'no'), null);
});

test('frozen historical selections reproduce both one-contract winner simulations', async () => {
  const {rows, weekRows} = await run();
  const orders = [...rows, ...weekRows].map(({domain, predictions:probs, picks, yesBid, yesAsk, outcome}) => {
    const sides = Object.fromEntries(Object.entries(picks).map(([k, v]) => [k, v.side]));
    const side = winnerSide({probs, sides, yesBid, yesAsk});
    return {domain, yesBid, yesAsk, outcome, side, quantity:1};
  });
  for (const [domain, expected] of [['btc', [305,48,25,3.37]], ['weather', [156,63,34,2.095]]]) {
    const selected = orders.filter(o => o.domain === domain);
    const {trades, wins, netWithHalfCentSlippage} = paper(selected);
    assert.deepEqual([selected.length, trades, wins, netWithHalfCentSlippage], expected);
  }
});

// Keep the closest range, with a qualifying NO at 41 cents and no legacy YES.
function btcRow(slot) {
  const row = structuredClone(first.row);
  row.asOf = iso(slot.at);
  row.close = slot.close;
  for (const range of row.ranges.slice(1)) Object.assign(range, {bid:0.2, ask:0.3});
  return row;
}

test('old locks replay unchanged and delayed results stay outside the matched window', () => {
  const j = new Journal();
  const original = j.lock(slots[0], first.row, j.evaluate(slots[0], first.row), null, Date.parse(first.recordedAt));
  assert.deepEqual(original.probs, first.p);
  const start = btc[0].at;
  j.resolve(original, {outcome:0, settledAt:first.row.close}, start);
  const row = btcRow(btc[0]);
  const pick = j.evaluate(btc[0], row);
  assert.equal(pick.probs.winner, pick.probs.prior);
  assert.equal(pick.sides.winner, 'no');
  assert.throws(() => j.lock(btc[0], row, {...pick, sides:{...pick.sides, winner:'yes'}}, null, start), /mismatch/);
  j.lock(btc[0], row, pick, null, start);
  const lines = j.records.map(r => JSON.stringify(r) + '\n').join('');
  const report = loadJournal(lines, start).report(start);
  assert.equal(report.btc.settled, 1);
  assert.equal(report.btc.scores.prior.paper.netWithHalfCentSlippage, -0.065);
  assert.equal(report.comparison.start, iso(winnerStart));
  assert.equal(report.comparison.btc.pending, 1);
  assert.equal(report.comparison.btc.settled, 0);
  assert.equal(report.comparison.combined.scores, null);
});

test('drawdown and daily profit follow result publication order, including unsupported fills', () => {
  const j = new Journal();
  const entries = btc.slice(0, 3).map((s, i) => {
    const row = btcRow(s);
    const depth = i === 0 ? null : {observedAt:iso(s.at), no:{ask:0.41, size:i === 1 ? 1 : 0.5}};
    return j.lock(s, row, j.evaluate(s, row), depth, s.at);
  });
  // Two losses precede a win, though the win had the middle forecast time.
  const settle = (i, outcome, when) => j.resolve(entries[i], {outcome, settledAt:btc[i].close}, when);
  settle(2, 1, winnerStart + 3*hour);
  settle(0, 1, winnerStart + 4*hour);
  const now = winnerStart + 25*hour;
  settle(1, 0, now);
  const {combined, btc:bitcoin} = comparison(j.records, now);
  assert.deepEqual(combined, bitcoin);
  const {winner, prior} = bitcoin.scores;
  assert.equal(winner.accuracy, prior.accuracy);
  assert.equal(prior.paper.roi, null);
  assert.equal(prior.paper.winRate, null);
  const p = winner.paper;
  assert.deepEqual([p.wins, p.trades, p.noTrades, p.yesTrades, p.supported, p.observed], [1,3,3,0,1,2]);
  assert.equal(p.outlay, 1.305);
  assert.equal(p.netWithHalfCentSlippage, -0.305);
  assert.equal(p.maxDrawdown, 0.87);
  assert.deepEqual(p.curve, [-0.87,-0.305]);
  assert.ok(Math.abs(p.winRate - 1/3) < 1e-6);
  assert.ok(Math.abs(p.roi - (-0.305 / 1.305)) < 1e-6);
});

test('each weather settlement and miss contributes to exactly one city and the combined comparison', t => {
  const j = new Journal();
  const chicago = slots.find(s => s.city === 'chi' && s.at >= winnerStart);
  const sample = JSON.parse(readFileSync('scripts/sample/model-inputs.json', 'utf8')).weather
    .find(r => r.features.city === 'chi');
  const {event} = schedule(chicago.date, CITIES.chi);
  const row = {
    ticker:event+'-B57.5', asOf:iso(chicago.at), close:iso(chicago.at+26*hour),
    features:{...sample.features, run:iso(Date.parse(chicago.date)-6*hour),
      priorRun:iso(Date.parse(chicago.date)-12*hour),
      strike:{strike_type:'between', floor_strike:57, cap_strike:58}},
    yesBid:0.2, yesAsk:0.21,
  };
  const pick = j.evaluate(chicago, row);
  assert.equal(pick.probs.winner, pick.probs.rolling);
  assert.equal(pick.sides.winner, 'no');
  const entry = j.lock(chicago, row, pick, null, chicago.at);
  const missed = slots.find(s => s.city === 'lax' && s.at > chicago.at);
  j.append({type:'missed', id:missed.id}, missed.deadline);
  const now = Date.parse(row.close) + minute;
  t.mock.method(Date, 'now', () => now);
  j.resolve(entry, {outcome:0, settledAt:row.close, high:55, highSettledAt:iso(now)}, now);
  const {cities, weather, combined} = j.report(now).comparison;
  assert.deepEqual(weather, combined);
  assert.deepEqual(cities.chi.scores, weather.scores);
  assert.equal(cities.chi.scores.winner.paper.netWithHalfCentSlippage, 0.175);
  assert.equal(cities.lax.missed, 1);
  assert.equal(weather.missed, 1);
  assert.equal(weather.settled, 1);
  for (const key of ['nyc','mia','lax']) assert.equal(cities[key].scores, null);
});
