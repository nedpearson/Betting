import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  calibratedWeatherDist, priceContracts, priceWeatherContract, weatherPredictors,
  weatherRawProbability, yesProbability,
} from './src/weatherOdds.ts';
import { WEATHER_CALIBRATION as fit } from './src/weatherCalibration.ts';
import { fitWeather } from './scripts/weather-model-rows.mjs';

const training = JSON.parse(readFileSync(new URL('./scripts/weather-training.json',import.meta.url)));
const first = training.observations[0];
const models = Object.entries(first.highs).map(([id,max])=>({ id, max, bias:0 }));
const dist = calibratedWeatherDist(models, first.city, fit);

test('generated calibration reproduces from the frozen, timestamped training set', () => {
  assert.deepEqual(fitWeather(training.observations),fit);
  assert.equal(training.observations.length+training.excluded.length,4*59);
  assert.equal(fit.cycleUTC,18);
  assert.equal(fit.cutoff,'2026-11-01T00:00:00.000Z');
  assert.ok(Date.parse(fit.lastSettlement)<Date.parse(fit.cutoff));
  assert.equal(training.providerChecked,236);
  for (const r of training.observations) {
    assert.ok(Date.parse(r.settledAt) < Date.parse(fit.cutoff));
    assert.ok(Date.parse(r.run)+10*3600000 <= Date.parse(r.asOf));
    assert.equal(new URL(r.forecastURL).searchParams.get('run')+'Z',r.run);
    assert.equal(new URL(r.settlementURL).searchParams.get('event_ticker'),r.event);
  }
});

test('rejects duplicate events, shifted runs, changed providers and late labels', () => {
  const rows = training.observations;
  assert.throws(()=>fitWeather([...rows,first]),/duplicate/);
  for (const change of [{run:first.asOf},{settledAt:fit.cutoff},{provider:null},{highs:{}}])
    assert.throws(()=>fitWeather([{...first,...change},...rows.slice(1)]));
});

test('forecast features strip existing corrections and cannot use market prices', () => {
  assert.ok(dist && dist.sigma>=1 && Number.isFinite(dist.mu));
  const shifted=models.map(m=>({...m,max:m.max+1,bias:1,yesBid:0.01,yesAsk:0.99}));
  assert.ok(Math.abs(calibratedWeatherDist(shifted,first.city,fit).mu-dist.mu)<1e-10);
  assert.equal(weatherPredictors(models.slice(1)),null);
  assert.equal(weatherPredictors([...models,models[0]]),null);
  assert.equal(calibratedWeatherDist(models,'unknown',fit),null);
  assert.equal(weatherRawProbability({},null),null);
  assert.equal(weatherRawProbability({strike_type:'greater',floor_strike:60},{...dist,obsLo:55}),null);
});

test('exclusive tails and inclusive bracket partition whole-degree settlement mass', () => {
  const k=Math.round(dist.mu);
  const strikes=[
    {strike_type:'less',cap_strike:k,floor_strike:null},
    {strike_type:'between',floor_strike:k,cap_strike:k+1},
    {strike_type:'greater',floor_strike:k+1,cap_strike:null},
  ];
  const probs=strikes.map(s=>weatherRawProbability(s,dist));
  assert.ok(probs.every(p=>p>0 && p<1));
  assert.ok(Math.abs(probs.reduce((a,b)=>a+b)-1)<1e-12);
  // Direct settlement residuals already include the difference between sources.
  assert.notEqual(probs[1],yesProbability(strikes[1],dist));
});

test('shared pricing preserves the old result and day-ahead conflict veto', () => {
  const c = {ticker:first.event,strike_type:'greater',floor_strike:Math.round(dist.mu),cap_strike:null,
    yes_bid:'0.48',yes_ask:'0.50',no_bid:'0.50',no_ask:'0.52'};
  const opts={dayAhead:true};
  assert.deepEqual(priceContracts([c],dist,opts)[0],priceWeatherContract(c,yesProbability(c,dist),opts));
  assert.equal(priceWeatherContract(c,0.8,opts).pick,null);
  assert.equal(priceWeatherContract(c,0.8,opts).conflict,true);
  assert.equal(priceWeatherContract(c,0.6,opts).pick,'YES');
  assert.equal(priceWeatherContract(c,NaN,opts).pick,null);
});
