import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { highDistribution, hourlyCoverage, openMeteoPoints, parseNwsObservations, priceContracts } from './src/weatherOdds.ts';

const ticker = 'KXHIGHCHI-26DEC20-B45.5';
const start = Date.parse('2026-12-20T06:00:00Z');
const end = start + 24 * 3600000;
const before = start - 40 * 60000;
const periods = (from = start, to = end, temperature = 46) => Array.from({ length: (to - from) / 3600000 }, (_, i) => ({
  startTime: new Date(from + i * 3600000).toISOString(), temperature, temperatureUnit: 'F',
}));
const forecast = (rows = periods(), updateTime = new Date(before - 3600000).toISOString()) => ({ properties: { updateTime, periods: rows } });
const om = (unit = '°F', offset = 0) => ({ utc_offset_seconds: offset, hourly_units: { temperature_2m_gfs_global: unit }, hourly: {
  time: periods().map(p => p.startTime.slice(0, 16)), temperature_2m_gfs_global: periods().map(() => 45),
} });

test('daily-high estimate rejects a single hour, a missing hour, and conflicting duplicate hours', () => {
  assert.equal(highDistribution({ ticker, now: before, nwsHourly: forecast(periods().slice(0, 1)) }), null);
  assert.equal(highDistribution({ ticker, now: before, nwsHourly: forecast(periods().filter((_, i) => i !== 14)) }), null);
  const duplicate = [...periods(), { ...periods()[14], temperature: 100 }];
  assert.equal(highDistribution({ ticker, now: before, nwsHourly: forecast(duplicate) }), null);
  const valid = highDistribution({ ticker, now: before, nwsHourly: forecast() });
  assert.equal(valid.models.length, 1);
  assert.deepEqual(valid.forecast_inputs.coverage.map(c => [c.expected_hours, c.observed_hours, c.complete]), [[24, 24, true]]);
});

test('coverage follows remaining hours, including the final partial hour, without requiring elapsed hours', () => {
  const now = start + 14 * 3600000 + 37 * 60000;
  const r = highDistribution({ ticker, now, nwsHourly: forecast(periods(start + 15 * 3600000), new Date(now - 3600000).toISOString()) });
  assert.ok(r);
  assert.equal(r.forecast_inputs.coverage[0].expected_hours, 9);
  assert.equal(r.forecast_inputs.coverage[0].complete, true);
  const last = highDistribution({ ticker, now: end - 10 * 60000, nwsHourly: forecast(periods(end - 3600000), new Date(end - 3600000).toISOString()) });
  assert.ok(last);
  assert.equal(last.forecast_inputs.coverage[0].expected_hours, 1);
  assert.equal(last.models[0].max, 46.3);
});

test('optional current-hour duplicates and off-hour samples cannot inflate a complete forecast', () => {
  const now = start + 14 * 3600000 + 37 * 60000;
  const current = start + 14 * 3600000;
  const base = periods(current);
  for (const extra of [{ ...base[0], temperature: 100 }, { ...base[0], startTime: new Date(current + 30 * 60000).toISOString(), temperature: 100 }]) {
    assert.equal(highDistribution({ ticker, now, nwsHourly: forecast([...base, extra], new Date(now - 3600000).toISOString()) }), null);
  }
});

test('Open-Meteo units and UTC offset are verified before temperatures are used', () => {
  assert.equal(Object.keys(openMeteoPoints(om())).length, 1);
  assert.deepEqual(openMeteoPoints(om('°C')), {});
  assert.deepEqual(openMeteoPoints(om('°F', -21600)), {});
  assert.equal(highDistribution({ ticker, now: before, openMeteo: om('°C') }), null);
  const invalidTimes = om(); invalidTimes.hourly.time[12] = 'December 20, 2026 18:00';
  assert.equal(highDistribution({ ticker, now: before, openMeteo: invalidTimes }), null);
  const infinite = om(); infinite.hourly.temperature_2m_gfs_global[12] = Infinity;
  assert.equal(highDistribution({ ticker, now: before, openMeteo: infinite }), null);
});

test('NWS timestamps require an offset and an explicitly stale/future issuance is excluded', () => {
  const noOffset = periods().map(p => ({ ...p, startTime: p.startTime.slice(0, -1) }));
  assert.equal(highDistribution({ ticker, now: before, nwsHourly: forecast(noOffset) }), null);
  assert.equal(highDistribution({ ticker, now: before, nwsHourly: forecast(periods(), new Date(before + 1000).toISOString()) }), null);
  assert.equal(highDistribution({ ticker, now: before, nwsHourly: forecast(periods(), new Date(before - 25 * 3600000).toISOString()) }), null);
  const invalidUnit = periods().map(p => ({ ...p, temperatureUnit: 'C' }));
  assert.equal(highDistribution({ ticker, now: before, nwsHourly: forecast(invalidUnit) }), null);
});

test('stale/future MinuteTemp current readings and future reports cannot contaminate a fresh NWS maximum', () => {
  const now = start + 14 * 3600000;
  const observedAt = new Date(now - 5 * 60000).toISOString();
  const nwsObservations = { features: [{ properties: { timestamp: observedAt, temperature: { value: 10.1, unitCode: 'wmoUnit:degC', qualityControl: 'V' } } }] };
  const base = { ticker, now, nwsObservations, nwsHourly: forecast(periods(now), new Date(now - 3600000).toISOString()) };
  for (const time of [new Date(now + 60000).toISOString(), new Date(now - 2 * 3600000).toISOString()]) {
    const r = highDistribution({ ...base, minuteTemp: { observation: { time, day: '2026-12-20', temperature_f: 99, high_f: 100 },
      reports: [{ type: 'cli', date: '2026-12-20', issued: new Date(now + 60000).toISOString(), max_f: 100 }] } });
    assert.equal(r.current.source, 'NWS');
    assert.ok(r.running.hi < 51);
    assert.equal(r.running.report, null);
  }
  const futureNws = { features: [{ properties: { timestamp: new Date(now + 1000).toISOString(), temperature: { value: 40, unitCode: 'wmoUnit:degC', qualityControl: 'V' } } }] };
  assert.deepEqual(parseNwsObservations(futureNws, start, end, now), []);
});

test('source issue time is separate from forecast coverage and unknown Open-Meteo vintage is explicit', () => {
  const r = highDistribution({ ticker, now: before, nwsHourly: forecast(), openMeteo: om() });
  assert.equal(r.forecast_inputs.nws_updated_at, new Date(before - 3600000).toISOString());
  assert.equal(r.forecast_inputs.nws_age_seconds, 3600);
  assert.equal(r.forecast_inputs.open_meteo_run_time, null);
  assert.equal(r.forecast_inputs.open_meteo_vintage_status, 'unverified');
  assert.ok(r.warnings.some(w => /vintage is unverified/.test(w)));
});

test('complete archived reconstruction retains the exact pre-audit forecast values', async () => {
  const { forecastAtCutoff } = await import('./scripts/weather-history.mjs');
  const runStart = Date.parse('2026-12-19T00:00:00Z');
  const weather = { latitude: 41.7861, longitude: -87.7522, utc_offset_seconds: 0, hourly_units: {},
    hourly: { time: Array.from({ length: 72 }, (_, i) => new Date(runStart + i * 3600000).toISOString().slice(0, 16)) } };
  for (const [id, value] of [['gfs_global', 44], ['ecmwf_ifs025', 46], ['icon_global', 48]]) {
    weather.hourly_units['temperature_2m_' + id] = '°F';
    weather.hourly['temperature_2m_' + id] = Array(72).fill(value);
  }
  const model = forecastAtCutoff({ city: { lat: 41.7861, lon: -87.7522 }, event: 'KXHIGHCHI-26DEC20',
    day: { start, end }, now: Date.parse('2026-12-19T18:00:00Z'), run: '2026-12-19T00:00' }, weather);
  // Captured by running the exact production source at 73baf290a5db6a17b8d66ef0d427affa9df26241.
  assert.deepEqual(model.dist, { obsLo: null, obsHi: null, mu: 46.79999999999999, sigma: 2.919332115399 });
  assert.deepEqual(model.models.map(m => m.max), [44.8, 46.8, 48.8]);
});

test('the live endpoint preserves research estimates but withholds unvalidated picks', async () => {
  // Source uses .js specifiers for the Vercel build; resolve their TypeScript
  // sources while executing this request-level regression directly with Node.
  const hook = registerHooks({ resolve(specifier, context, next) {
    try { return next(specifier, context); } catch (error) {
      if (error.code === 'ERR_MODULE_NOT_FOUND' && specifier.endsWith('.js')) return next(specifier.slice(0, -3) + '.ts', context);
      throw error;
    }
  } });
  const { weatherOdds } = await import('./api/_weather_odds.ts');
  hook.deregister();
  const market = { ticker, event_ticker: 'KXHIGHCHI-26DEC20', title: '45–46°F on December 20', yes_sub_title: '45° to 46°',
    status: 'active', close_time: '2026-12-21T05:59:00Z', strike_type: 'between', floor_strike: 45, cap_strike: 46,
    yes_bid_dollars: '0.38', yes_ask_dollars: '0.39', no_bid_dollars: '0.61', no_ask_dollars: '0.62' };
  const oldFetch = globalThis.fetch, oldNow = Date.now;
  let responseMarkets = [market];
  globalThis.fetch = async url => {
    const u = String(url);
    if (u.includes('external-api.kalshi.com')) return Response.json({ cursor: '', markets: responseMarkets });
    if (u.includes('api.weather.gov/gridpoints')) return Response.json(forecast());
    if (u.includes('api.open-meteo.com')) return Response.json(om());
    throw Error('Unexpected request: ' + u);
  };
  Date.now = () => before;
  const res = { code: null, body: null, setHeader() {}, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  try {
    await weatherOdds({ method: 'GET', query: { ticker } }, res, false);
    assert.equal(res.code, 200);
    assert.equal(res.body.validation.status, 'research_only');
    const row = res.body.contracts[0];
    assert.equal(row.pick, null);
    assert.match(row.holdReason, /out-of-sample settlements/);
    assert.ok(Number.isFinite(row.model_yes) && Number.isFinite(row.gap));
    assert.ok(res.body.model.forecast_inputs.nws_fetched_at);
    assert.equal(res.body.model.forecast_inputs.open_meteo_vintage_status, 'unverified');
    const unguarded = priceContracts([{ ...row, yes_ask: '0.39', no_ask: '0.62', yes_bid: '0.38', no_bid: '0.61' }], res.body.model.dist, { dayAhead: true });
    assert.equal(unguarded[0].pick, 'NO', 'fixture must exercise a real pick that the endpoint withholds');
    let clock = before;
    for (const invalid of [[market, market], [market, null], [{ ...market, ticker: 'KXHIGHCHI-26DEC20-B47.5' }]]) {
      responseMarkets = invalid;
      clock += 16000;
      Date.now = () => clock;
      await weatherOdds({ method: 'GET', query: { ticker } }, res, false);
      assert.equal(res.code, 502);
      assert.equal(res.body.contracts, undefined);
    }
  } finally { globalThis.fetch = oldFetch; Date.now = oldNow; }
});

test('impossible and ambiguous private station errors cannot set a model peak', () => {
  const base = {ticker,now:before,nwsHourly:forecast()};
  const raw = highDistribution(base);
  const score = {model:'NWS Gridpoint Forecast',days:20,high_mae:1.4,high_bias:-1};
  for (const scores of [[{...score,high_bias:-12}],[{...score,high_mae:-1}],[{...score,days:31}],
      [{...score,days:10.5}],[score,score],{broken:true},[null]]) {
    const result = highDistribution({...base,minuteTemp:{scores}});
    assert.deepEqual(result.dist,raw.dist);
    assert.equal(result.models[0].biasSource,'default');
  }
  assert.equal(highDistribution({...base,minuteTemp:{scores:[score]}}).models[0].biasSource,'measured');
});

test('Miami 80–81°F conflict stays a hold and invalid precision cannot inflate its observed high', () => {
  const event='KXHIGHMIA-26DEC21', now=Date.parse('2026-12-21T17:03:00Z');
  const observation={day:'2026-12-21',time:'2026-12-21T17:00:00Z',temperature_f:78.8,high_f:78.8};
  const nwsHourly=forecast(periods(Date.parse(observation.time),Date.parse('2026-12-22T05:00Z'))
    .map(p=>({...p,temperature:76})),observation.time);
  const scores=[{model:'NWS Gridpoint Forecast',days:20,high_mae:1.76,high_bias:-0.8}];
  const estimate = bounds => highDistribution({ticker:event,now,nwsHourly,minuteTemp:{observation:{...observation,...bounds},scores}});
  const m=estimate({min_f:77.9,max_f:79.7});
  assert.ok(Math.abs(m.dist.obsLo-77.9)<1e-6 && Math.abs(m.dist.obsHi-80.6)<1e-6);
  const [row]=priceContracts([{ticker:event+'-B80.5',strike_type:'between',floor_strike:80,cap_strike:81,
    yes_bid:'0.03',yes_ask:'0.05',no_bid:'0.95',no_ask:'0.97'}],m.dist);
  assert.equal(row.model_yes.toFixed(3),'0.452');
  assert.equal(row.market_yes,0.04);
  assert.equal(row.conflict,true);
  assert.equal(row.pick,null);
  for(const bounds of [{min_f:77,max_f:98},{min_f:84,max_f:88},{min_f:90,max_f:76},{max_f:98}])
    assert.deepEqual(estimate(bounds).dist,estimate({}).dist);
});
