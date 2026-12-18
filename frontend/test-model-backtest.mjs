import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { bitcoinEvent, probabilities, run, weatherEvent, rollingWeather } from './scripts/model-backtest.mjs';
import { WEATHER_CALIBRATION } from './src/weatherCalibration.ts';

import { paper } from './scripts/astra-backtest.mjs';

const read = file => JSON.parse(readFileSync(file, 'utf8'));
const data = read('scripts/sample/model-inputs.json');

test('offline comparison reproduces the app and all original quotes, labels, picks and quantities', async () => {
  const {summary, diagnostics} = await run();
  assert.deepEqual(summary, read('src/modelComparison.json'));
  const {prior, fresh} = summary.cohorts;
  assert.equal(prior.all.n, 94);
  assert.equal(prior.weather.n, 44);
  assert.equal(prior.btc.n, 50);
  assert.equal(prior.all.prior.paper.trades, 21);
  assert.equal(prior.all.prior.paper.wins, 4);
  assert.equal(prior.all.prior.paper.net, -39.48);
  assert.equal(fresh.btc.n, 92);
  assert.equal(fresh.weather.n, 112);
  assert.equal(summary.week.n, 163);
  assert.equal(summary.week.prior.paper.net, -38.08);
  assert.equal(fresh.all.prior.oneContract.net, -2.09);
  assert.equal(diagnostics.fresh.excluded.length, 4);
  assert.equal(diagnostics.fresh.nearestBtc.n, 96);
  for (const sample of [prior, fresh]) {
    assert.equal(sample.all.n, sample.btc.n + sample.weather.n);
    assert.equal(sample.all.market.paper, null);
    for (const name of ['prior','raw','priorBlend','blend']) {
      const p = sample.all[name].paper;
      assert.equal(p.trades, sample.btc[name].paper.trades + sample.weather[name].paper.trades);
      assert.ok(Math.abs(p.netWithHalfCentSlippage - p.net + 0.005*p.contracts) < 1e-8);
    }
  }
});

test('market weight is identical and independent of the settlement', () => {
  const p = probabilities(0.2, 0.8, 0.4, 0.6);
  assert.equal(p.market, 0.5);
  assert.ok(Math.abs(p.blend - 0.6) < 1e-12);
  assert.ok(Math.abs(p.priorBlend - 0.4) < 1e-12);
  assert.throws(() => probabilities(0.1, null, 0.2, 0.3));
  assert.throws(() => probabilities(0.1, 0.2, 0.4, 0.3));
});

test('changing labels cannot change forecasts, entries or BTC rankings', () => {
  const row = data.weather[0];
  const modified = weatherEvent({...row, outcome:1-row.outcome});
  for (const field of ['picks','predictions']) assert.deepEqual(modified[field], weatherEvent(row)[field]);
  const opposite = structuredClone(data.btc[0]);
  for (const r of opposite.ranges) r.outcome = 1 - r.outcome;
  const before = bitcoinEvent(data.btc[0]), after = bitcoinEvent(opposite);
  assert.deepEqual(before.primary.predictions, after.primary.predictions);
  assert.deepEqual(before.primary.picks, after.primary.picks);
  assert.equal(before.primary.ticker, after.primary.ticker);
  for (const name of Object.keys(before.screen)) assert.equal(before.screen[name]?.ticker, after.screen[name]?.ticker);
});

test('weather model rejects future runs, incomplete inputs and a late fit', () => {
  const row = data.weather[0];
  for (const changes of [{run:row.close}, {priorRun:row.asOf}, {models:row.features.models.slice(1)}]) {
    assert.throws(() => weatherEvent({...row, features:{...row.features,...changes}}));
  }
  assert.throws(() => weatherEvent(row, {...WEATHER_CALIBRATION, lastSettlement:row.asOf}));
  assert.throws(() => weatherEvent({...row, yesBid:0}));
});

test('reject duplicate events, future settlements, missing originals and wrong decision horizons', async () => {
  await assert.rejects(run({...data, weather:[...data.weather, data.weather[0]]}), /Duplicate event/);
  await assert.rejects(run({...data, btc:data.btc.slice(0,-1)}), /Missing original/);
  const btc = structuredClone(data.btc[0]);
  assert.throws(() => bitcoinEvent({...btc, close:btc.asOf}));
  btc.ranges[0].settledAt = '2199-01-01T00:00:00Z';
  assert.throws(() => bitcoinEvent(btc), /Invalid settlement/);
});

test('a later weather settlement cannot update an earlier rolling forecast', () => {
  const rows = data.weather.filter(r => r.features.city === 'nyc').slice(0, 5);
  const original = rollingWeather(rows);
  const changed = structuredClone(rows);
  changed[0].high += 10;
  const after = rollingWeather(changed.reverse());
  for (const [i, row] of original.entries()) {
    if (Date.parse(row.asOf) <= Date.parse(rows[0].highSettledAt))
      assert.equal(row.predictions.rolling, after[i].predictions.rolling);
    else assert.notEqual(row.predictions.rolling, after[i].predictions.rolling);
  }
  assert.equal(original[0].predictions.rolling, original[0].predictions.raw);
  assert.notEqual(original.at(-1).predictions.rolling, after.at(-1).predictions.rolling);
});

test('a whole-cent fee stays exact even for a binary floating point price', () => {
  const fill = {side:'yes', quantity:25, yesAsk:0.2, outcome:0};
  assert.equal(paper([fill]).fees, 0.28);
  assert.equal(paper([{...fill, quantity:26}]).fees, 0.30);
  assert.equal(paper([{...fill, side:'no', yesBid:0.8}]).fees, 0.28);
});
