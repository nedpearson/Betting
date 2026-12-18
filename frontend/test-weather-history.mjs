import test from 'node:test';
import assert from 'node:assert/strict';
import { CITIES, blendForecast } from './src/weatherOdds.ts';
import { schedule } from './scripts/weather-history.mjs';
import { extraURLs, stationReadings, sensitivity, supplementalEvidence } from './scripts/weather-evidence.mjs';

const hour = 3600000;
const plan = schedule('2026-12-07', CITIES.nyc);

test('the decision precedes the local climate day, including at UTC month boundaries', () => {
  for (const city of [CITIES.nyc,CITIES.chi,CITIES.mia,CITIES.lax]) {
    const p = schedule('2026-12-01', city);
    assert.equal(p.day.start - p.now, hour);
    assert.equal(p.run, '2026-11-30T12:00');
    const [global, regional, station] = extraURLs(p).map(s => new URL(s).searchParams);
    for (const q of [global, regional]) {
      assert.equal(q.get('run'), '2026-11-30T18:00');
      assert.ok(p.now - Date.parse(q.get('run') + 'Z') >= 10*hour);
    }
    assert.equal(p.now-Date.parse(station.get('ets')), 2*hour);
    assert.equal(station.get('station'), city.station.slice(1));
  }
});

// Public KNYC observation returned by extraURLs(plan)[2].
const report = 'station,valid,metar,tmpf\nNYC,2026-12-07 01:51,KNYC 070151Z AUTO VRB06G19KT 10SM OVC018 11/07 A3004 RMK AO2 SLP165 T01060067 $,51.00';
test('ASOS station, publication buffer, temperature and raw METAR time must agree', () => {
  const parse = (s, t = plan.now) => stationReadings(s, 'KNYC', t);
  assert.deepEqual(parse(report), [{ t: Date.parse('2026-12-07T01:51Z'), f: 51 }]);
  assert.deepEqual(parse(report, plan.now-hour), []);
  for (const s of [report.replace('070151Z','070051Z'), report.replace('KNYC','KMIA'),
    report.replace('AUTO','COR'), report.replace('51.00','M'), report.replace('T01060067','')])
    assert.deepEqual(parse(s), []);
});

// Raw maxima for the 12Z and 18Z runs in the public KNYC case above.
const ids = ['gfs_global', 'ecmwf_ifs025', 'icon_global', 'ncep_hrrr_conus'];
const maxima = values => values.map((v,i) => ({id:ids[i], max:v+0.8, bias:0.8, mae:2.2}));
const prior = maxima([65.6,64.4,65.9]);
const revised = maxima([65.4,64.5,65,63.9]);
const dist = blendForecast(prior,24);

test('only a like-for-like revision counts and regional data affect the range alone', () => {
  const s = sensitivity(prior,revised,dist);
  assert.equal(s.mean,blendForecast(revised.slice(0,3),24).mu);
  assert.equal(s.moved,false);
  assert.equal(s.wide,false);
  assert.equal(s.span.toFixed(1),'2.0');
  const missing = sensitivity(prior,revised.slice(1),dist);
  assert.equal(missing.moved,null);
  assert.equal(missing.delta,null);
  assert.equal(sensitivity(prior,revised,{ ...dist,sigma:Math.abs(s.delta) }).moved,true);
  assert.equal(sensitivity(prior,revised,{ ...dist,sigma:s.span/2 }).wide,false);
});

test('an absent supplemental run cannot create a revision or a missing target-day reading', () => {
  const contract = { strike_type:'between', floor_strike:66, cap_strike:67 };
  const evidence = supplementalEvidence(plan, {models:prior,dist},contract,[null,null,report]);
  assert.ok(evidence.some(s => s.includes('comparison is unavailable')));
  assert.ok(evidence.some(s => s.includes('65.5 and 67.5')));
  assert.ok(evidence.some(s => s.includes('observations are in the future')));
  assert.doesNotMatch(evidence.join(' '),/2026|KXHIGH|https?:|070151Z/);
});
