import test from 'node:test';
import assert from 'node:assert/strict';
import { checkedDetail, freshMarket, modelValue, pickValue, screenWeather, weatherValue } from './src/pickQuality.ts';
import { priceWeatherContract } from './src/weatherOdds.ts';
import { evaluateLiveMarkets } from './api/_eval.ts';

const now = Date.parse('2026-12-18T00:55:00Z');
const stamp = (delta = 0) => new Date(now + delta).toISOString();
const market = {
  ticker: 'KXHIGHMIA-26DEC18-B77.5', yes_ask: '0.50', yes_bid: '0.49', no_ask: '0.51', no_bid: '0.50',
  is_stale: false, status: 'active', close_time: stamp(86_400_000), fetched_at: stamp(),
};
const row = Object.freeze({ ...priceWeatherContract(market, 0.28), status: 'active', close_time: market.close_time });
const snapshot = {
  validation: { status: 'validated' }, // Explicitly validated test fixture; live feeds remain research-only.
  event: 'KXHIGHMIA-26DEC18', retrieved: stamp(), quotes_fetched_at: stamp(-10_000), city: { key: 'mia' },
  climate_day: { start: stamp(3600_000), end: market.close_time }, contracts: [row],
  model: { forecast: { models: 3, mu: 76, sigma: 2.5 }, over: false },
};
const screen = (patch = {}, m = market, error = null) => screenWeather({ ...snapshot, ...patch }, error, m, now).contracts[0];

test('likely winners require a strict majority and positive expected net on a single contract', () => {
  assert.deepEqual(weatherValue(screen()), { chance: .72, cost: .535, net: .185, likelyWinner: true });
  assert.equal(pickValue(.5, .2).likelyWinner, false);
  assert.equal(pickValue(.23, .15).likelyWinner, false);
  assert.equal(pickValue(.8, .775).likelyWinner, false);
  assert.equal(pickValue(.8, .7749).likelyWinner, true);
  assert.equal(pickValue(.66, .1111).cost, .1261);
  for (const bad of [null, NaN, -1, 0, 1, 1.01]) assert.equal(pickValue(.66, bad), null);
  assert.equal(weatherValue({ ...row, conflict: true }), null);
  assert.equal(weatherValue({ ...row, pick: null }), null);
});

test('markets require fresh open quotes, future close, and a matching two-sided book', () => {
  assert.equal(freshMarket(market, now), true);
  for (const patch of [
    { is_stale: true }, { status: 'paused' }, { close_time: stamp() }, { close_time: null },
    { fetched_at: stamp(-90_000) }, { fetched_at: stamp(6000) }, { fetched_at: null },
    { no_bid: '0.44' }, { yes_bid: '0.50' }, { yes_bid: null }, { yes_ask: '0.48' }, { no_ask: '0.55' },
  ]) assert.equal(freshMarket({ ...market, ...patch }, now), false);
});

test('contract review needs a matching fresh detail response', () => {
  const detail = { contract: market, retrieved: stamp() };
  assert.equal(checkedDetail(market, detail, now).is_stale, false);
  assert.equal(checkedDetail(market, null, now).is_stale, true);
  assert.equal(checkedDetail(market, { ...detail, retrieved: stamp(-95_000) }, now).is_stale, true);
  assert.equal(checkedDetail(market, { ...detail, contract: { ...market, yes_ask: '0.55' } }, now).is_stale, true);
  assert.equal(checkedDetail(market, { ...detail, contract: { ...market, status: 'closed' } }, now).is_stale, true);
});

test('a status alone cannot certify a model or its side-specific probability', () => {
  const model = {
    validation: { status: 'validated' }, // Synthetic permitted-pick case, not a live model claim.
    ticker: market.ticker, action: 'BUY_NO', estimated_probability: '0.72', conservative_probability: '0.68',
    entry_price: '0.51', max_entry_price: '0.55', conservative_edge: '0.12',
  };
  assert.equal(modelValue(market, model, now), null);
  for (const patch of [
    { validation: undefined }, { validation: {} }, { validation: { status: 'research_only' } }, { validation: { status: 'unknown' } },
    { conservative_probability: '.52' }, { conservative_probability: '0.53' }, { conservative_probability: '0.8' },
    { max_entry_price: '0.5' }, { entry_price: '0.50' }, { conservative_edge: '0' }, { ticker: 'OTHER' },
  ]) assert.equal(modelValue(market, { ...model, ...patch }, now), null);
});

test('weather picks are withdrawn on failed refresh, stale sources, mismatches and incomplete prices', () => {
  assert.match(screen({}, market, 'failed').holdReason, /Refresh failed/);
  assert.match(screen({}, { ...market, yes_ask: '0.53', no_bid: '0.47' }).holdReason, /agree/);
  for (const patch of [
    { event: 'KXHIGHNY-26DEC18' }, { retrieved: stamp(-120_000) }, { quotes_fetched_at: stamp(-120_000) },
    { quotes_fetched_at: null }, { model: { over: true } }, { model: { forecast: null } },
    ...[{ close_time: stamp() }, { status: 'settled' }, { yes_bid: 0 }, { no_ask: null },
      { model_yes: null }, { market_yes: null }, { edge: null }, { model_yes: .49 }]
      .map(fields => ({ contracts: [{ ...row, ...fields }] })),
  ]) {
    const result = screen(patch);
    assert.equal(result.pick, null);
    assert.ok(result.holdReason);
    assert.equal(weatherValue(result), null);
  }
  assert.equal(row.pick, 'NO');
});

test('intraday weather needs current observations with a running high, day-ahead does not', () => {
  const day = { start: stamp(-7_200_000), end: market.close_time };
  const model = { ...snapshot.model, running_high: { lo: 76, hi: 78 }, current: { f: 76, time: stamp(-600_000) } };
  assert.equal(screen().pick, 'NO');
  assert.equal(screen({ climate_day: day }).pick, null);
  assert.equal(screen({ climate_day: day, model }).pick, 'NO');
  model.current.time = stamp(-1_800_000);
  assert.equal(screen({ climate_day: day, model }).pick, null);
});

test('the BTC scanner rejects stale Coinbase ticks, malformed prices, invalid strikes and expired books', async t => {
  const ticker = 'KXBTC-26DEC1720-B45250';
  const valid = { ticker, status: 'active', close_time: new Date(Date.now() + 300_000).toISOString(),
    strike_type: 'between', floor_strike: 45200, cap_strike: 45299.99, yes_ask_dollars: '0.20', yes_bid_dollars: '0.19' };
  const spot = { time: new Date().toISOString(), price: '45250.00' };
  let feed = [valid];
  t.mock.method(globalThis, 'fetch', async url => Response.json(url.includes('coinbase.com') ? spot : { markets: feed }));
  assert.equal((await evaluateLiveMarkets()).bestTrade?.ticker, ticker);
  feed = [{ status: 'closed' }, { close_time: '1970-01-01T00:00:00Z' }, { yes_bid_dollars: '0.21' },
    { yes_ask_dollars: '0.20text' }, { cap_strike: '45300error' }, { floor_strike: 46000 },
    { ticker: 'KXETH-26DEC1720-B45250' }].map(patch => ({ ...valid, ...patch }));
  assert.equal((await evaluateLiveMarkets()).bestTrade, null);
  feed = [valid];
  for (const time of [undefined, new Date(Date.now() - 120_000).toISOString(), new Date(Date.now() + 60_000).toISOString()]) {
    spot.time = time;
    assert.equal((await evaluateLiveMarkets()).bestTrade, null);
  }
});

test('Bitcoin NO research independently clears the one-contract costs without changing standard picks', async t => {
  const base = {
    ticker: 'KXBTC-26DEC1720-B45350', status: 'active', strike_type: 'between', floor_strike: 45300, cap_strike: 45399.99,
    close_time: new Date(Date.now() + 298000).toISOString(), yes_ask_dollars: '0.50', yes_bid_dollars: '0.49', no_ask_dollars: '0.51',
  };
  const spot = { time: new Date().toISOString(), price: '45250' };
  let feed = [base];
  t.mock.method(globalThis, 'fetch', async url => Response.json(url.includes('coinbase.com') ? spot : { markets: feed }));
  const result = await evaluateLiveMarkets();
  assert.deepEqual(result.opportunities, []);
  assert.equal(result.bestTrade, null);
  assert.equal(result.likelyWinners.length, 1);
  const pick = result.likelyWinners[0];
  assert.equal(pick.action, 'BUY_NO');
  assert.equal(pick.estimated_probability, '0.7584');
  assert.equal(pick.conservative_edge, '0.1834');
  assert.equal(pick.entry_price, '0.5100');
  assert.equal(pick.recommended_contracts, '0');
  assert.equal(pick.recommended_stake, '0');
  assert.match(pick.evidence_summary, /53.5¢/);
  assert.equal(modelValue({ ...market, ticker: pick.ticker, fetched_at: new Date().toISOString(), close_time: base.close_time }, pick), null,
    'a raw research candidate must not become a displayed recommendation');
  const yes = { ...base, ticker: 'KXBTC-26DEC1720-B45250', floor_strike: 45200, cap_strike: 45299.99,
    yes_bid_dollars: '0.19', yes_ask_dollars: '0.20', no_ask_dollars: '0.81' };
  feed = [yes];
  const prior = await evaluateLiveMarkets();
  assert.equal(prior.bestTrade.action, 'BUY_YES');
  feed = [base, yes];
  const mixed = await evaluateLiveMarkets();
  assert.deepEqual(mixed.opportunities, prior.opportunities);
  assert.deepEqual(mixed.bestTrade, prior.bestTrade);
  assert.deepEqual(mixed.likelyWinners, [pick]);
  feed = [{ no_ask_dollars: null }, { no_ask_dollars: '0.50' }, { no_ask_dollars: '0.51bad' },
    { yes_bid_dollars: '0.36', no_ask_dollars: '0.64' }, { status: 'closed' },
    { floor_strike: 45000, cap_strike: 45600 }].map(patch => ({ ...base, ...patch }));
  assert.deepEqual((await evaluateLiveMarkets()).likelyWinners, []);
});

test('far-tail first page does not hide two-sided BTC ranges or expand the default live selection', async t => {
  const close_time = new Date(Date.now() + 300000).toISOString();
  const base = { status:'active', strike_type:'between', close_time, floor_strike:45200, cap_strike:45299.99 };
  const tail = Array.from({length:45}, (_,i) => ({...base, ticker:'KXBTC-E-B'+(50000+i),yes_bid_dollars:'0.00',yes_ask_dollars:'0.01',no_ask_dollars:'1.00'}));
  const yes = {...base,floor_strike:45150,cap_strike:45349.99,ticker:'KXBTC-E-B45250',yes_bid_dollars:'0.19',yes_ask_dollars:'0.20',no_ask_dollars:'0.81'};
  const no = {...base,ticker:'KXBTC-E-B45350',floor_strike:45300,cap_strike:45399.99,yes_bid_dollars:'0.49',yes_ask_dollars:'0.50',no_ask_dollars:'0.51'};
  t.mock.method(globalThis,'fetch',async url=>Response.json(url.includes('coinbase.com')?
    {price:'45250.00',time:new Date().toISOString()}:
    {markets:[...tail,yes,no].slice(0,Number(new URL(url).searchParams.get('limit')))}));
  const r = await evaluateLiveMarkets();
  assert.equal(r.bestTrade,null);
  assert.deepEqual(r.opportunities,[]);
  assert.deepEqual(r.likelyWinners.map(x=>[x.action,x.recommended_contracts]),[['BUY_YES','0'],['BUY_NO','0']]);
});
