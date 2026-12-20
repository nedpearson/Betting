import test from 'node:test';
import assert from 'node:assert/strict';
import { priceWeatherContract } from './src/weatherOdds.ts';
import { screenWeather, weatherValue, weatherValidationReason } from './src/pickQuality.ts';
import { forecastAdjustmentSummary, reasonsFor } from './src/oddsReasoning.ts';

const now = Date.parse('2026-12-20T05:18:00Z');
const event = 'KXHIGHCHI-26DEC20';
const close = '2026-12-21T06:00:00Z';
const stamp = new Date(now).toISOString();
const market = {
  ticker: `${event}-B45.5`, strike_type: 'between', floor_strike: 45, cap_strike: 46,
  yes_bid: '0.39', yes_ask: '0.40', no_bid: '0.60', no_ask: '0.61',
  status: 'active', close_time: close, fetched_at: stamp, is_stale: false,
};
function row(m = market, p = 0.6) {
  return { ...priceWeatherContract(m, p, { dayAhead: true }), status: 'active', close_time: close };
}
function snapshot(contracts = [row()]) {
  return {
    validation: { status: 'validated' }, // Test-only validation; production remains research_only.
    event, retrieved: stamp, quotes_fetched_at: stamp, city: { key: 'chi', station: 'KMDW' },
    climate_day: { start: '2026-12-20T06:00:00Z', end: close },
    model: { over: false, forecast: { models: 1, mu: 46, sigma: 2.75 }, models: [{ biasSource: 'default' }] },
    contracts,
  };
}

test('live weather cues default closed without explicit validation while preserving research data', () => {
  const source = snapshot();
  assert.equal(source.contracts[0].pick, 'YES');
  for (const validation of [undefined, {}, { status: 'research_only' }, { status: 'unknown' }]) {
    const screened = screenWeather({ ...source, validation }, null, market, now);
    assert.equal(screened.contracts[0].pick, null);
    assert.match(screened.contracts[0].holdReason, /not been validated/);
    assert.equal(screened.contracts[0].model_yes, 0.6);
    assert.equal(screened.contracts[0].yes_ask, 0.4);
    assert.equal(screened.contracts[0].researchUsable, true);
    assert.equal(weatherValue(screened.contracts[0]), null);
  }
  assert.equal(source.contracts[0].pick, 'YES', 'screening must not mutate the source snapshot');
  assert.equal(weatherValidationReason(source), null);
});

test('closed, ended, stale and empty books cannot display research probabilities or a misleading midpoint', () => {
  const original = snapshot();
  original.validation = { status: 'research_only' };
  const empty = { ...original.contracts[0], status: 'closed', yes_bid: 0, yes_ask: 1, no_bid: 0, no_ask: 1, market_yes: 0.5 };
  const cases = [
    [{ ...original, contracts: [empty] }, /closed/],
    [{ ...original, contracts: [{ ...empty, status: 'active' }] }, /two-sided quote/],
    [{ ...original, model: { ...original.model, over: true } }, /climate day has ended/],
    [{ ...original, retrieved: new Date(now - 120_000).toISOString() }, /fresh weather and price data/],
  ];
  for (const [input, reason] of cases) {
    const result = screenWeather(input, null, undefined, now).contracts[0];
    assert.match(result.holdReason, reason);
    assert.equal(result.researchUsable, false);
    for (const key of ['model_yes', 'market_yes', 'gap', 'yes_ask', 'no_ask', 'yes_bid', 'no_bid', 'edge', 'pick'])
      assert.equal(result[key], null, key + ' must not be presented as a current estimate');
  }
  assert.equal(original.contracts[0].model_yes, 0.6, 'source snapshot remains unchanged');
});

test('server research-only reason is retained rather than a manufactured positive edge', () => {
  const data = snapshot();
  data.validation = { status: 'research_only', reason: 'Awaiting independent forward outcomes.' };
  const screened = screenWeather(data, null, market, now);
  assert.equal(screened.contracts[0].holdReason, data.validation.reason);
  assert.equal(screened.contracts[0].pick, null);
});

test('the three-cent weather hurdle includes the same conservative cost allowances shown in the card', () => {
  const below = row(market, 0.448);
  assert.ok(below.edge.yes.edgeAfterFee > 0.03, 'legacy unrounded fee alone clears its old hurdle');
  assert.equal(weatherValue(below), null, 'only 2.3 cents remain after the displayed allowances');
  assert.equal(screenWeather(snapshot([below]), null, market, now).contracts[0].pick, null);
  const at = row(market, 0.455);
  assert.equal(weatherValue(at).net, 0.03);
  assert.equal(screenWeather(snapshot([at]), null, market, now).contracts[0].pick, 'YES');
});

function partition() {
  const make = (suffix, strike_type, floor_strike, cap_strike, bid, ask, p) => row({
    ...market, ticker: `${event}-${suffix}`, strike_type, floor_strike, cap_strike,
    yes_bid: bid.toFixed(2), yes_ask: ask.toFixed(2), no_bid: (1 - ask).toFixed(2), no_ask: (1 - bid).toFixed(2),
  }, p);
  return [
    make('T45', 'less', null, 45, 0.09, 0.11, 0.10),
    make('B45.5', 'between', 45, 46, 0.69, 0.71, 0.35),
    make('T46', 'greater', 46, null, 0.43, 0.45, 0.55),
  ];
}

test('one credible bracket conflict holds picks across the complete event distribution', () => {
  const contracts = partition();
  assert.equal(contracts[1].conflict, true);
  assert.equal(contracts[2].pick, 'YES');
  const screened = screenWeather(snapshot(contracts), null, undefined, now);
  assert.ok(screened.contracts.every(c => c.pick === null));
  assert.ok(screened.contracts.every(c => /All brackets are held/.test(c.holdReason)));
});

test('an incomplete partition or unusable conflicting book cannot manufacture an event-wide finding', () => {
  const partial = partition().slice(1);
  assert.equal(screenWeather(snapshot(partial), null, undefined, now).contracts[1].pick, 'YES');
  const badBook = partition();
  badBook[1] = { ...badBook[1], yes_bid: 0, no_ask: 1 };
  const result = screenWeather(snapshot(badBook), null, undefined, now);
  assert.equal(result.contracts[1].pick, null);
  assert.equal(result.contracts[2].pick, 'YES');
});

test('forecast explanations distinguish measured station corrections from defaults and missing metadata', () => {
  const defaults = { forecast: { models: 2 }, models: [{ biasSource: 'default' }, { biasSource: 'default' }] };
  assert.match(forecastAdjustmentSummary(defaults), /no measured station error corrections/);
  const mixed = { ...defaults, models: [{ biasSource: 'measured' }, { biasSource: 'default' }] };
  assert.match(forecastAdjustmentSummary(mixed), /1 of 2 models and default adjustments for 1/);
  assert.match(forecastAdjustmentSummary({ forecast: { models: 12 } }), /unverified correction history/);
  const data = snapshot();
  data.climate_day.start = '2099-01-01T00:00:00Z';
  data.contracts[0] = { ...data.contracts[0], pick: null, holdReason: 'Research only.' };
  const explanation = reasonsFor(market.ticker, data)[0];
  assert.match(explanation, /default adjustments; no measured station error corrections/);
  assert.doesNotMatch(explanation, /corrected for their past errors/);
});
