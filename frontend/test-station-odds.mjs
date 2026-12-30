import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// Resolve Vercel .js imports in Node 24, with an isolated request cache per test.
let id = 0;
async function fixture(t, pages = [], observation) {
  const hook = registerHooks({ resolve(specifier, context, next) {
    try { return next(specifier, context); } catch (e) {
      if (e.code === 'ERR_MODULE_NOT_FOUND' && specifier.endsWith('.js')) return next(specifier.slice(0, -3) + '.ts', context);
      throw e;
    }
  } });
  const { weatherOdds } = await import('./api/_weather_odds.ts?test=' + ++id).finally(() => hook.deregister());
  const state = { now: start + 180 * minute, urls: [], privateReads: 0, snapshot: {}, brackets: [{}] };
  t.mock.method(Date, 'now', () => state.now);
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url.startsWith(station + '/observations?')) {
      state.urls.push(url);
      assert.equal(init.redirect, 'error');
      assert.equal(init.credentials, 'omit');
      if (!pages.length) return new Response(null, {status:503});
      return Response.json(pages.shift());
    }
    if (url.startsWith('https://external-api.kalshi.com/')) return Response.json({ cursor: '', markets: state.brackets.map(patch => ({
      ticker, event_ticker: event, status: 'active', close_time: iso(1439),
      floor_strike: 45, cap_strike: 46, strike_type: 'between',
      yes_bid_dollars: '0.38', yes_ask_dollars: '0.39', no_bid_dollars: '0.61', no_ask_dollars: '0.62',
      ...patch,
    })) });
    if (url.startsWith('https://api.weather.gov/gridpoints/')) return Response.json({ properties: {
      updateTime: iso(-60), periods: Array.from({length:24}, (_, i) => ({ startTime:iso(i*60),temperature:46,temperatureUnit:'F' })),
    } });
    if (url.startsWith('https://weatheredge.bridgebox.ai/')) {
      state.privateReads++;
      return Response.json({state:'personal_research', station:'KMDW', observation, models:[], errors:[], retrieved:iso(180), ...state.snapshot});
    }
    return new Response(null,{status:503});
  });
  state.run = async (privateFeed = false, token = false) => {
    const res = {setHeader(){}, status(code){ this.code=code; return this; }, json(body){ this.body=body; }};
    await weatherOdds({ method:'GET', query:{ticker}, headers:token ? {'x-vercel-oidc-token':'fixture'} : {} },res,privateFeed);
    return res;
  };
  return state;
}

const event = 'KXHIGHCHI-26DEC20', ticker = event+'-B45.5';
const station = 'https://api.weather.gov/stations/KMDW';
const next = station+'/observations?cursor=test%3D';
const start = Date.parse('2026-12-20T06:00:00Z'), minute = 60000;
const iso = m => new Date(start + minute * m).toISOString();
const row = (m, value = 8, origin = station) => ({ properties: {
  timestamp:iso(m), station:origin, temperature:{value,unitCode:'wmoUnit:degC',qualityControl:'V'},
} });
const page = (...features) => ({features});
const more = (...features) => ({features,pagination:{next}});

test('live odds use the earlier daily high on page two and discard yesterday', async t => {
  const state = await fixture(t,[more(row(175),row(115)),page(row(55,15),row(-5,40))]);
  const {code,body} = await state.run();
  assert.equal(code,200);
  assert.deepEqual(state.urls,[station+'/observations?start=2026-12-20T06%3A00%3A00Z&limit=500',next]);
  assert.deepEqual(body.nws_coverage,{status:'complete',pages:2,observations:3,latest_at:iso(175)});
  assert.equal(body.model.readings,'NWS');
  assert.ok(body.model.running_high.lo > 58 && body.model.running_high.hi < 62);
  assert.equal(body.contracts[0].pick,null);
  assert.equal(state.privateReads,0);
});

for (const [name,pages] of [
  ['raw gap',[page(row(175),row(40))]],
  ['temperature missing inside gap',[page(row(175),row(115,null),row(55))]],
  ['incorrect station',[page(row(175),row(115,8,'https://api.weather.gov/stations/KORD'),row(55))]],
  ['missing early coverage',[page(row(175),row(95))]],
  ['failed continuation',[more(row(175),row(115))]],
  ['future time',[page(row(181),row(115),row(55))]],
]) test('live odds block '+name+' even with a complete forecast', async t => {
  const state = await fixture(t,pages);
  const {code,body} = await state.run();
  assert.equal(code,502);
  assert.equal(body.sources.nws_observations,false);
  assert.equal(body.nws_coverage.status,'unavailable');
  assert.equal(body.model,null);
  assert.deepEqual(body.contracts,[]);
});

test('a cached observation expires on the same clock as the market board', async t => {
  const state = await fixture(t,[page(row(160.1),row(100),row(40))]);
  assert.equal((await state.run()).code,200);
  state.now += 6000;
  assert.equal((await state.run()).code,502);
  assert.equal(state.urls.length,1);
});

test('a fresh private daily high works independently and never reaches a public or uncredentialed request', async t => {
  const state = await fixture(t,[],{day:'2026-12-20',time:iso(175),temperature_f:46,high_f:48});
  const {code,body} = await state.run(true,true);
  assert.equal(code,200);
  assert.equal(body.model.readings,'minuteTemp');
  assert.equal(body.nws_coverage.status,'unavailable');
  assert.equal(body.sources.minutetemp,true);
  assert.ok(!Object.hasOwn(body.contracts[0],'without_minutetemp_yes'));
  for (const args of [[false,true],[true,false]]) {
    const res = await state.run(...args);
    assert.equal(res.code,502);
    assert.equal(res.body.sources.minutetemp,false);
    assert.equal(res.body.model,null);
  }
  assert.equal(state.privateReads,1);
});

const readings = () => [page(row(175),row(115),row(55))];
const high = {day:'2026-12-20',time:iso(175),temperature_f:46,high_f:48};
test('midnight heartbeat is private and cannot stand in for weather pricing inputs', async t=>{
  const state=await fixture(t,[],{...high,time:iso(-3),day_mode:'nws_climate_day'});
  state.now=start+5*minute;
  state.snapshot.retrieved=iso(5);
  const {code,body}=await state.run(true,true);
  assert.equal(code,502);
  assert.equal(body.minute_rollover_at,iso(-3));
  assert.equal(body.minute_station,undefined);
  assert.equal(body.minute_board,undefined);
  assert.equal(body.model,null);
  assert.equal(body.sources.minutetemp,false);
  for(const args of [[true,false],[false,true]]) assert.equal((await state.run(...args)).body.minute_rollover_at,undefined);
});
for (const complete of [true,false]) test('temperature alone is owner telemetry with '+(complete?'complete':'missing')+' public coverage', async t => {
  const point = {...high,high_f:null};
  const state = await fixture(t, complete ? readings() : [], point);
  state.brackets = completeLadder();
  const {code,body} = await state.run(true,true);
  assert.equal(code,complete ? 200 : 502);
  assert.deepEqual(body.minute_station,point);
  assert.equal(body.minute_board,undefined);
  assert.ok(body.minute_hold);
  assert.ok(body.contracts.every(c => !c.pick && !Object.hasOwn(c,'without_minutetemp_yes')));
  if (complete) assert.equal(body.model.readings,'NWS');
  else assert.equal(body.model,null);
  for (const args of [[false,true],[true,false]]) {
    const other = (await state.run(...args)).body;
    assert.equal(other.minute_station,undefined);
    assert.deepEqual(body.model?.dist,other.model?.dist);
  }
});
test('private impact compares each exact YES bracket to the same public snapshot, preserving zero', async t => {
  const state = await fixture(t,readings(),high);
  state.brackets = [{ticker:event+'-B47.5',floor_strike:47,cap_strike:48},{}];
  state.snapshot.scores = [{model:'NWS Gridpoint Forecast',days:20,high_mae:2,high_bias:-1}];
  const {code,body} = await state.run(true,true);
  assert.equal(code,200);
  assert.equal(body.model.models[0].biasSource,'measured');
  assert.equal(body.contracts[0].model_yes,0);
  assert.ok(body.contracts[0].without_minutetemp_yes > 0);
  assert.ok(body.contracts[1].model_yes > body.contracts[1].without_minutetemp_yes);
  assert.ok(body.contracts.every(c => c.pick === null));
  for (const args of [[false,true],[true,false]]) {
    const result = await state.run(...args);
    assert.equal(result.code,200);
    assert.equal(result.body.model.models[0].biasSource,'default');
    assert.deepEqual(body.contracts.map(c=>[c.ticker,c.without_minutetemp_yes]),result.body.contracts.map(c=>[c.ticker,c.model_yes]));
    assert.doesNotMatch(JSON.stringify(result.body),/without_minutetemp_yes|minute_high_conflict/);
  }
  assert.equal(state.urls.length,1);
  assert.equal(state.privateReads,1);
});

test('private report disagreement is visible only to the owner and withholds the comparison', async t => {
  const state = await fixture(t,readings(),high);
  const report = {type:'cli',date:high.day,issued:iso(110),max_f:48};
  state.snapshot.reports = [report,{...report,type:'dsm',issued:iso(170),max_f:47}];
  const {body} = await state.run(true,true);
  assert.deepEqual(body.model.minute_high_conflict,{rounded:48,source:'DSM',report:47});
  assert.ok(!Object.hasOwn(body.contracts[0],'without_minutetemp_yes'));
  assert.doesNotMatch(JSON.stringify((await state.run(false,true)).body),/minute_high_conflict|without_minutetemp_yes|DSM/);
});

test('a rounded match allows a comparison, ignoring a report that has not been issued yet', async t => {
  const state = await fixture(t,readings(),{...high,high_f:47.8});
  const report = {type:'cli',date:high.day,issued:iso(170),max_f:48};
  state.snapshot.reports = [report,{...report,issued:iso(182),max_f:50}];
  const {body} = await state.run(true,true);
  assert.ok(!Object.hasOwn(body.model,'minute_high_conflict'));
  assert.ok(Number.isFinite(body.contracts[0].without_minutetemp_yes));
});

test('a stale private snapshot falls back to NWS without a comparison', async t => {
  const state = await fixture(t,readings(),{...high,time:iso(168)});
  state.snapshot.retrieved = iso(169);
  const {body} = await state.run(true,true);
  assert.equal(body.model.readings,'NWS');
  assert.ok(!Object.hasOwn(body.contracts[0],'without_minutetemp_yes'));
});

test('a report from another station cannot support a paired estimate', async t => {
  const state = await fixture(t,readings(),high);
  state.snapshot.reports = [{type:'cli',station:'KORD',date:high.day,issued:iso(170),max_f:48}];
  const {body} = await state.run(true,true);
  assert.ok(!Object.hasOwn(body.model,'minute_high_conflict'));
  assert.ok(!Object.hasOwn(body.contracts[0],'without_minutetemp_yes'));
});

for (const patch of [{status:'closed'}, {close_time:iso(180)}, {yes_bid_dollars:null}, {no_ask_dollars:'0.5'},
  {yes_ask_dollars:'0.38',no_bid_dollars:'0.62'}, {yes_bid_dollars:'0.43',yes_ask_dollars:'0.44',no_bid_dollars:'0.56',no_ask_dollars:'0.57'}]) {
  test('no paired change for unsafe or conflicting quote '+JSON.stringify(patch), async t => {
    const state = await fixture(t,readings(),high);
    state.brackets = [patch];
    const {code,body} = await state.run(true,true);
    assert.equal(code,200);
    assert.ok(!Object.hasOwn(body.contracts[0],'without_minutetemp_yes'));
  });
}

for (const patch of [{high_f:null},{time:iso(130)},{time:iso(190)},{day:'2026-12-19'}]) {
  test('a private reading cannot replace missing daily coverage with '+JSON.stringify(patch), async t => {
    const state = await fixture(t,[],{day:'2026-12-20',time:iso(175),temperature_f:46,high_f:48,...patch});
    assert.equal((await state.run(true,true)).code,502);
  });
}

test('day-ahead forecasts need no station data and an ended day cannot produce new odds', async t => {
  const state = await fixture(t);
  state.now = start - minute;
  const res = await state.run();
  assert.equal(res.code,200);
  assert.equal(res.body.nws_coverage.status,'not_started');
  assert.equal(res.body.model.running_high,null);
  state.now = start + 1440*minute;
  const ended = await state.run();
  assert.equal(ended.code,502);
  assert.equal(ended.body.nws_coverage.status,'ended');
  assert.equal(state.urls.length,0);
});

const stationScore = {model:'NWS Gridpoint Forecast',days:20,high_mae:2,high_bias:1};
test('a day-ahead private replay adjusts only matching forecasts, never copying the previous high or publicizing scores',async t=>{
  const state = await fixture(t,[],{day:'2026-12-19',time:iso(-4),temperature_f:85,high_f:97});
  state.now = start - minute;
  state.snapshot = {retrieved:iso(-2), scores:[stationScore,{...stationScore,model:'GFS Global'}],
    reports:[{type:'cli',station:'KMDW',date:'2026-12-19',issued:iso(-5),max_f:99}]};
  const {body,code} = await state.run(true,true);
  assert.equal(code,200);
  assert.equal(body.model.minute_adjusted_models,1);
  assert.equal(body.model.models[0].biasSource,'measured');
  assert.equal(body.model.models[0].max,45);
  assert.equal(body.model.current,null);
  assert.equal(body.model.running_high,null);
  assert.equal(body.model.readings,null);
  assert.equal(body.model.dist.obsHi,null);
  assert.ok(!body.minute_board);
  assert.equal(body.contracts[0].pick,null);
  assert.ok(Number.isFinite(body.contracts[0].without_minutetemp_yes));
  assert.notEqual(body.contracts[0].model_yes,body.contracts[0].without_minutetemp_yes);
  for (const args of [[false,true],[true,false]]) {
    const pub=(await state.run(...args)).body;
    assert.equal(pub.sources.minutetemp,false);
    assert.equal(pub.model.models[0].biasSource,'default');
    assert.equal(pub.contracts[0].model_yes,body.contracts[0].without_minutetemp_yes);
    assert.doesNotMatch(JSON.stringify(pub),/minute_adjusted_models|without_minutetemp_yes/);
  }
  assert.equal(state.privateReads,1);
  assert.equal(state.urls.length,0);
});

test('day-ahead comparison excludes stale, future, foreign, duplicate and unusable station scores', async t=>{
  const state=await fixture(t);
  state.now=start-30*minute;
  for (const change of [
    {station:'KORD'}, {retrieved:iso(-60)}, {retrieved:iso(-1)}, {retrieved:'2026-12-20T05:30:00'},
    {scores:[{...stationScore,station:'KORD'}]}, {scores:[stationScore,stationScore]},
    {scores:[{...stationScore,days:9}]}, {scores:[{...stationScore,high_bias:3}]},
    {scores:[{...stationScore,model:'GFS Global'}]}, {scores:[]},
  ]) {
    state.now+=16000;
    state.snapshot={retrieved:new Date(state.now).toISOString(),scores:[stationScore],...change};
    const {body,code}=await state.run(true,true);
    assert.equal(code,200);
    assert.equal(body.model.models[0].biasSource,'default');
    assert.equal(body.model.minute_adjusted_models,undefined);
    assert.equal(body.contracts[0].without_minutetemp_yes,undefined);
  }
});

test('day-ahead scores need no live observation and do not override conflicting or invalid prices', async t=>{
  const state=await fixture(t);
  state.now=start-10*minute;
  state.snapshot={retrieved:iso(-10),scores:[stationScore]};
  for (const patch of [{yes_bid_dollars:null},{no_ask_dollars:'0.5'},
    {yes_bid_dollars:'0.8',yes_ask_dollars:'0.81',no_bid_dollars:'0.19',no_ask_dollars:'0.2'}]) {
    state.now+=16000;
    state.brackets=[patch];
    const {body}=await state.run(true,true);
    assert.equal(body.model.minute_adjusted_models,1);
    assert.equal(body.contracts[0].without_minutetemp_yes,undefined);
  }
});

test('crossing station midnight drops the day-ahead adjustments until same-day evidence arrives',async t=>{
  const state=await fixture(t,[],{day:'2026-12-19',time:iso(-1),temperature_f:46,high_f:50});
  state.now=start-5000;
  state.snapshot={retrieved:iso(-1),scores:[stationScore]};
  assert.equal((await state.run(true,true)).body.model.minute_adjusted_models,1);
  state.now=start+1000;
  const {body,code}=await state.run(true,true);
  assert.equal(state.privateReads,2); // Midnight invalidates the station cache immediately.
  assert.equal(code,502);
  assert.equal(body.model,null);
  assert.equal(body.minute_board,undefined);
});

test('only the latest verified station report may set the high in the private pricing model', async t => {
  const state = await fixture(t,readings(),high);
  const report = {type:'cli',station:'KMDW',date:high.day,issued:iso(170),max_f:48};
  state.snapshot.reports = [
    {...report,issued:iso(160),max_f:50}, report,
    {...report,station:'KORD',issued:iso(171),max_f:85},
    {...report,issued:iso(172),max_f:80.4},
    {...report,issued:iso(-1),max_f:88},
    {...report,issued:iso(179),max_f:90},
  ];
  state.snapshot.retrieved = iso(178);
  const {code,body} = await state.run(true,true);
  assert.equal(code,200);
  assert.equal(body.model.running_high.report,48);
  assert.ok(body.model.running_high.hi < 49);
  assert.ok(!Object.hasOwn(body.contracts[0],'without_minutetemp_yes'));
});

test('discarding a stale private snapshot also drops its reports and forecast weights', async t => {
  const state = await fixture(t,readings(),{...high,time:iso(168)});
  state.snapshot.retrieved = iso(169);
  state.snapshot.reports = [{type:'cli',date:high.day,issued:iso(165),max_f:85}];
  state.snapshot.scores = [{model:'NWS Gridpoint Forecast',days:20,high_mae:2,high_bias:-1}];
  const {body} = await state.run(true,true);
  const reference = (await state.run(false)).body;
  assert.equal(body.model.readings,'NWS');
  assert.deepEqual(body.model.dist,reference.model.dist);
});

function completeLadder() {
  return [44,45,47,49,51,52].map((v,i) => {
    const phrase = i===0 ? 'less than 45' : i===5 ? 'greater than 52' : 'between '+v+'-'+(v+1);
    return {
      ticker:event+'-'+(i===0?'T45':i===5?'T52':'B'+(v+.5)), market_type:'binary',
      open_time:iso(-60),strike_type:i===0?'less':i===5?'greater':'between',
      floor_strike:i===0?null:v,cap_strike:i===5?null:v+1,
      rules_primary:'If the maximum temperature recorded at Chicago (CLIMDW) for Dec 20, 2026, is '+phrase+
        '° fahrenheit according to The Weather Company, then the market resolves to Yes.',
    };
  });
}

for (const [name, pages] of [
  ['missing day start', [page(row(179,9.1))]],
  ['gap between measurements', [page(row(179,9.1),row(40))]],
  ['failed next page', [more(row(179,9.1),row(119))]],
  ['a gap after an earlier peak', [page(row(179),row(50,9.1))]],
]) test('partial NWS data vetoes a contradicted private high despite '+name, async t => {
  const state = await fixture(t,pages,high);
  state.brackets = completeLadder();
  const {body,code} = await state.run(true,true);
  assert.equal(code,200);
  assert.equal(body.nws_coverage.status,'unavailable');
  assert.equal(body.sources.nws_observations,false);
  // At 9.1°C even the lower bound is 48.29°F, above the private upper bound of 48.1°F.
  assert.equal(body.model.public_high_conflict,true);
  assert.match(body.minute_hold,/High readings disagree/);
  assert.equal(body.minute_board,undefined);
  assert.ok(body.contracts.every(c=>!Object.hasOwn(c,'without_minutetemp_yes')));
  assert.equal((await state.run(false)).code,502);
});

test('partial public evidence cannot veto a compatible high or use unverified observations', async t => {
  const rejected = row(178,20);
  rejected.properties.temperature.qualityControl = 'X';
  // A whole 9°C has a 47.3°F lower bound. Its range overlaps the private high.
  const state = await fixture(t,[page(row(180.01,20),row(179,9),rejected,row(177,20,station+'X'),row(-1,20))],high);
  state.brackets = completeLadder();
  for (const elapsed of [0,2000]) {
    state.now += elapsed;
    const {body} = await state.run(true,true);
    assert.equal(body.nws_coverage.status,'unavailable');
    assert.equal(body.model.public_high_conflict,undefined);
    assert.equal(body.minute_board.high_f,48);
    assert.equal(body.minute_hold,undefined);
  }
  assert.equal(state.urls.length,1);
});

for (const [name, observation] of [
  ['missing', undefined],
  ['stale', {...high,time:iso(150)}],
  ['conflicting station', {...high,station:'KORD',station_id:'KMDW'}],
  ['conflicting station_id', {...high,station:'KMDW',station_id:'KORD'}],
]) test('owner odds hold with complete NWS coverage and a '+name+' MinuteTemp reading', async t => {
  const state = await fixture(t,readings(),observation);
  state.brackets = completeLadder();
  const {body,code} = await state.run(true,true);
  assert.equal(code,200);
  assert.equal(body.terms_verified,true);
  assert.equal(body.nws_coverage.status,'complete');
  assert.equal(body.model.readings,'NWS');
  assert.ok(body.minute_hold);
  assert.equal(body.minute_board,undefined);
  assert.equal(body.minute_station,undefined);
  const publicOnly = (await state.run(false,true)).body;
  assert.equal(publicOnly.minute_hold,undefined);
  assert.deepEqual(body.model.dist,publicOnly.model.dist);
});

test('day-ahead owner station context is private, expires and never changes the target forecast', async t => {
  const observation = {day:'2026-12-19',time:iso(-4),temperature_f:61,high_f:78};
  const state = await fixture(t,[],{...observation,station:'KMDW',station_id:'KMDW',low_f:52});
  state.brackets = completeLadder();
  state.now = start - minute;
  state.snapshot = {retrieved:iso(-2),scores:[stationScore]};
  const {body,code} = await state.run(true,true);
  assert.equal(code,200);
  assert.equal(body.terms_verified,true);
  assert.deepEqual(body.minute_station,observation);
  assert.equal(body.minute_board,undefined);
  assert.equal(body.minute_hold,undefined);
  assert.equal(body.model.minute_adjusted_models,1);
  assert.equal(body.model.current,null);
  assert.equal(body.model.running_high,null);
  for (const args of [[false,true],[true,false]]) {
    const result = (await state.run(...args)).body;
    assert.equal(result.minute_station,undefined);
    if (!args[0]) assert.equal(result.minute_hold,undefined);
  }
  state.now += 16000;
  state.snapshot.observation = {...observation,time:iso(-30)};
  const stale = (await state.run(true,true)).body;
  assert.equal(stale.minute_station,undefined);
  assert.deepEqual(stale.model.dist,body.model.dist);
  assert.deepEqual(stale.contracts.map(c=>c.model_yes),body.contracts.map(c=>c.model_yes));
  state.now += 16000;
  state.snapshot = {retrieved:iso(-1),scores:[]};
  const unadjusted = (await state.run(true,true)).body;
  assert.equal(unadjusted.model.minute_adjusted_models,undefined);
  assert.ok(unadjusted.minute_hold);
  assert.deepEqual(unadjusted.minute_station,observation);
});

test('top gaps require a complete owner-only ladder with verified terms for this climate day', async t => {
  const pages = [...readings(), ...readings(), page(row(175),row(115),row(55,15))];
  const state = await fixture(t,pages,high);
  state.brackets = completeLadder();
  const data=(await state.run(true,true)).body;
  assert.equal(data.terms_verified,true);
  assert.equal(data.minute_board.high_f,48);
  assert.equal(data.minute_board.markets.length,6);
  assert.equal(data.minute_board.markets[1].ticker,ticker);
  assert.equal(data.minute_board.markets[1].fetched_at,data.quotes_fetched_at);
  const publicOnly=(await state.run(false,true)).body;
  assert.equal(publicOnly.terms_verified,true);
  assert.ok(!publicOnly.minute_board);
  assert.ok(!(await state.run(true,false)).body.minute_board);
  state.now+=16000;
  const rules = state.brackets[1].rules_primary;
  state.brackets[1].rules_primary=rules.replace('CLIMDW','CLIORD');
  const wrongTerms=(await state.run(true,true)).body;
  assert.equal(wrongTerms.terms_verified,false);
  assert.equal(wrongTerms.terms_hold,'Unsupported settlement rule.');
  assert.ok(!wrongTerms.minute_board);
  state.now+=16000;
  state.brackets[1].rules_primary=rules;
  const conflict=(await state.run(true,true)).body;
  assert.equal(conflict.model.public_high_conflict,true);
  assert.ok(!conflict.minute_board);
  assert.ok(conflict.contracts.every(c=>!Object.hasOwn(c,'without_minutetemp_yes')));
});

test('a conflicting series or payout on any bracket invalidates paper pricing without losing station telemetry', async t => {
  const state=await fixture(t,[],high);
  for(const patch of [
    {series_ticker:'KXHIGHNY'}, {notional_value_dollars:'2.0000'}, {notional_value_dollars:true},
    {notional_value_dollars:'1.00',notional_value:99}, {notional_value_dollars:'1.0001'},
  ]){
    state.brackets=completeLadder();
    Object.assign(state.brackets[4],patch);
    const {body}=await state.run(true,true);
    assert.equal(body.terms_verified,false,JSON.stringify(patch));
    assert.equal(body.minute_hold,body.terms_hold);
    assert.equal(body.minute_board,undefined);
    assert.equal(body.minute_station.high_f,high.high_f);
    assert.equal((await state.run(false,true)).body.terms_verified,false);
    state.now+=16000;
  }
  state.brackets=completeLadder().map((m,i)=>({...m,series_ticker:i?'KXHIGHCHI':null,
    notional_value_dollars:[null,1,'1','1.0','1.00','1.0000'][i],notional_value:i?100:null}));
  const {body}=await state.run(true,true);
  assert.equal(body.terms_verified,true);
  assert.equal(body.minute_board.markets.length,6);
});

test('a verified station can report without quotes, with no odds or private data in public mode', async t => {
  const state = await fixture(t,readings(),high);
  state.brackets = [];
  const {body,code} = await state.run(true,true);
  assert.equal(code,502);
  assert.deepEqual(body.minute_station,high);
  assert.equal(body.event,event);
  assert.equal(body.city.station,'KMDW');
  assert.equal(body.minute_board,undefined);
  assert.equal(body.contracts,undefined);
  assert.equal((await state.run(false,true)).body.minute_station,undefined);
});

test('a new observation after midnight replaces the previous station day without waiting for cache expiry', async t => {
  const state = await fixture(t,[],{day:'2026-12-19',time:iso(-1),temperature_f:52,high_f:78});
  state.brackets = completeLadder();
  state.now = start-5000;
  state.snapshot = {retrieved:iso(-1),scores:[stationScore]};
  assert.equal((await state.run(true,true)).body.minute_station.high_f,78);
  state.now = start+1000;
  state.snapshot = {retrieved:iso(0),observation:{...high,time:iso(0)}};
  const {body,code} = await state.run(true,true);
  assert.equal(code,200);
  assert.equal(body.minute_station.day,high.day);
  assert.equal(body.minute_board.high_f,48);
  assert.equal(body.model.readings,'minuteTemp');
  assert.equal(body.model.current.f,46);
  assert.ok(body.model.running_high.hi < 50);
});

test('subsecond bridge clock skew accepts an older point without backdating future observations or reports',async t=>{
  const state=await fixture(t,[],high);
  state.snapshot={retrieved:new Date(state.now+600).toISOString(),
    reports:[{type:'cli',date:high.day,issued:new Date(state.now+200).toISOString(),max_f:55}]};
  const first=(await state.run(true,true)).body;
  assert.equal(first.minute_station.time,high.time);
  assert.equal(first.model.readings,'minuteTemp');
  assert.equal(first.model.running_high.report,null);
  state.now+=16000;
  state.snapshot={retrieved:new Date(state.now+600).toISOString(),
    observation:{...high,time:new Date(state.now+200).toISOString()}};
  assert.equal((await state.run(true,true)).body.minute_station,undefined);
  state.now+=16000;
  state.snapshot={retrieved:new Date(state.now+2500).toISOString()};
  assert.equal((await state.run(true,true)).body.minute_station,undefined);
});
