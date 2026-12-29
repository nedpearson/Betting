import test from 'node:test';
import assert from 'node:assert/strict';
import { changes } from './api/_watch_rules.ts';
import { build } from 'esbuild';
import { priceWeatherContract } from './src/weatherOdds.ts';

// Exercise the real mapping, screening, signal and portfolio code in process.
// Replace only the network boundaries, never reading credentials or calling Astra.
const compiled = await build({
  entryPoints:['api/_watch_feed.ts'], platform:'node', format:'esm', write:false, bundle:true,
  plugins:[{name:'offline', setup(b) {
    b.onResolve({filter:/_(kalshi|weather_exit|weather_odds)\.js$/}, ({path}) => ({path, namespace:'fixture'}));
    b.onLoad({filter:/.*/,namespace:'fixture'}, () => ({contents:`
      export const getKalshiCredentials = () => ({}),
        kalshiRequest = (...args) => globalThis.fixture.account(...args),
        weatherExit = (req,res) => globalThis.fixture.read('book',req,res),
        weatherOdds = (req,res) => globalThis.fixture.read('forecast',req,res);`}));
  }}],
});
const { liveSignals } = await import('data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text).toString('base64'));

const now = Date.parse('2028-01-16T03:30:00Z');
const stamp = (delta=0) => new Date(now+delta).toISOString();
const event = 'KXHIGHNY-28JAN15', first = event+'-B46.5', second = event+'-B44.5';
const close_time = '2028-01-16T04:59:00Z';

function setup(t) {
  t.mock.timers.enable({apis:['Date'],now});
  t.after(() => { delete globalThis.fixture; });
  const strikes = [['T42','less',null,42,.05],['B42.5','between',42,43,.15],
    ['B44.5','between',44,45,.25],['B46.5','between',46,47,.4],
    ['B48.5','between',48,49,.10],['T49','greater',49,null,.05]];
  const contracts = strikes.map(([suffix,strike_type,floor_strike,cap_strike,p])=>({
    ...priceWeatherContract({ticker:event+'-'+suffix,strike_type,floor_strike,cap_strike,
      yes_bid:(p-.01).toFixed(2),yes_ask:(p+.01).toFixed(2),no_bid:(1-p-.01).toFixed(2),no_ask:(1-p+.01).toFixed(2)},p),
    status:'active',close_time,
  }));
  const forecast = {event,contracts,city:{key:'nyc',station:'KNYC'},terms_verified:true,
    validation:{status:'research_only'},retrieved:stamp(),quotes_fetched_at:stamp(),
    climate_day:{start:'2028-01-15T05:00:00Z',end:'2028-01-16T05:00:00Z'},
    model:{forecast:{mu:46,sigma:1.5,models:3},current:{time:stamp(-30000),source:'minuteTemp',f:40},
      readings:'minuteTemp',running_high:{lo:41,hi:42},over:false},
    minute_board:{high_f:41.5,markets:contracts.map(c=>({ticker:c.ticker,event_ticker:event}))}};
  const book = ticker => ({ticker,close_time,fetched_at:stamp(),feeRate:.07,yes:[[.25,20]],no:[[.52,20]],
    group:{event,outcomes:contracts.map(row=>row.ticker)}});
  const row = (ticker,position_fp) => ({ticker,position_fp,market_exposure_dollars:'1.50',
    realized_pnl_dollars:'0.00',fees_paid_dollars:'0.04'});
  const state = {
    calls:[], forecast, positions:[row(first,'-8.10'),row(second,'-4.25')], orders:[],
    books:{[first]:book(first),[second]:book(second)},
    account(method,path) {
      assert.equal(method,'GET');
      state.calls.push(path);
      return {ok:true,data:path.startsWith('/portfolio/orders?')
        ? {orders:state.orders} : {market_positions:state.positions}};
    },
    read(kind,req,res) {
      state.calls.push(kind);
      const ticker=req.query.ticker;
      const result=kind==='forecast' && ticker===event ? state.forecast : state.books[ticker];
      res.status(result?200:502).json(result);
    },
  };
  return globalThis.fixture=state;
}
const run = async () => (await liveSignals({})).signals;

test('watch attaches protective trims without changing full-sale signals or reading extra books',async t=>{
  const f=setup(t);
  const rows=await run();
  assert.deepEqual(rows.map(s=>[s.ticker,s.action,s.plan,s.quantity,s.limit]),[
    [first,'HOLD','PARTIAL',8.10,.52],[second,'HOLD','HOLD',4.25,.52],
  ]);
  assert.deepEqual(f.calls.slice(2),['forecast','book','book']);
  assert.equal(f.calls.length,5);
  assert.ok(rows.every(s=>!('book' in s) && !('position' in s)));
  f.positions[1].position_fp='-8.10';
  assert.deepEqual((await run()).map(s=>s.plan),['HOLD','HOLD']);
});

test('watch distinguishes full and marginal value exits in a fully priced single holding',async t=>{
  const f=setup(t);
  f.positions.pop();
  f.books[first].no=[[.73,12]];
  assert.equal((await run())[0].plan,'FULL');
  f.books[first].no=[[.73,2],[.4,20]];
  const [s]=await run();
  assert.equal(s.action,'HOLD');
  assert.equal(s.plan,'PARTIAL');
  f.books[first].no=[[.40,20]];
  assert.equal((await run())[0].plan,'HOLD');
});

test('a stale, missing, mixed, incompletely priced or resting sibling cannot create a standalone plan',async t=>{
  const f=setup(t);
  const original=f.books[second];
  const blocked=async()=>{
    const rows=await run();
    assert.ok(rows.some(s=>s.ticker===first && s.quantity===8.1));
    assert.ok(rows.every(s=>!('plan' in s)));
  };
  for (const patch of [{group:undefined},{fetched_at:stamp(-25000)},{feeRate:null},{no:[]},{no:[[.52,1]]}]) {
    f.books[second]={...original,...patch};
    await blocked();
  }
  delete f.books[second];
  await blocked();
  f.books[second]=original;
  f.positions[1].position_fp='4.25';
  await blocked();
  f.positions[1].position_fp='-4.25';
  f.orders=[{ticker:second}];
  assert.deepEqual(await run(),[]);
  f.orders=[{ticker:event+'-T42'}];
  assert.deepEqual(await run(),[]);
  f.orders=[{ticker:'KXHIGHNY-28JAN16-T42'}];
  assert.equal((await run())[0].plan,'PARTIAL');
});

test('disputed forecasts keep liquidity signals with no plan classification',async t=>{
  const f=setup(t);
  f.forecast.model.public_high_conflict=true;
  const rows=await run();
  assert.equal(rows.length,2);
  assert.ok(rows.every(s=>s.action===null && s.limit===.52 && !('plan' in s)));
});

test('a research-only HOLD flip prices the protective trim for paper without publishing a decision or billing a review',async t=>{
  const f=setup(t);
  const check=async prev=>changes(prev,await liveSignals({}),now);
  const start=await check({});
  f.books[first].no=[[.73,4],[.67,6]];
  f.orders=[{ticker:event+'-T42'}];
  const pending=await check(start.previous);
  assert.deepEqual(pending.notices,[]);
  assert.deepEqual(pending.signals,[]);
  f.orders=[];
  const snapshot=await liveSignals({});
  const clean=changes({[first]:{side:'NO',action:'HOLD',depth:2,plan:'HOLD'}},snapshot,now);
  assert.equal(snapshot.signals[0].action,'SELL');
  const {quantity,limit,avg,exitFee} = snapshot.signals[0].trim;
  assert.deepEqual([quantity,limit],[3.85,.73]);
  assert.ok(Math.abs(avg-.73)<1e-12);
  assert.equal(exitFee,snapshot.paper[0].rows[0].fees);
  assert.notEqual(exitFee,snapshot.signals[0].exitFee);
  assert.deepEqual(start.notices,[]);
  assert.deepEqual(clean.notices,[]);
  assert.equal(clean.previous[first].action,null);
  assert.ok(clean.signals.every(s=>!s.modelValidated && s.action===null && s.hold===null && s.win===null &&
    !('plan' in s) && !('trim' in s)));
  assert.equal(clean.signals[0].limit,.67);
  assert.deepEqual((await check(clean.previous)).notices,[]);
});

test('a research-only full sale stays in paper even when bids clearly beat modeled value',async t=>{
  const f=setup(t);
  f.positions.pop();
  f.books[first].no=[[.73,12]];
  const snapshot=await liveSignals({});
  const result=changes({[first]:{action:'HOLD',side:'NO',depth:2}},snapshot,now);
  assert.equal(snapshot.paper[0].rows[0].sold,8.1);
  assert.deepEqual(result.notices,[]);
  const [quote]=result.signals;
  assert.equal(quote.action,null);
  assert.equal(quote.plan,undefined);
  assert.equal(quote.quantity,8.1);
  assert.equal(quote.limit,.73);
  assert.ok(quote.exitFee>0);
});

test('paper snapshot carries only the protected slice, net fees and original basis, separate from alerts',async t=>{
  const f=setup(t);
  const sample=await liveSignals({});
  assert.equal(sample.paper.length,1);
  const [{rows,at,closes}]=sample.paper;
  assert.equal(at,now);
  assert.equal(closes,Date.parse(close_time));
  assert.deepEqual(rows[0],{ticker:first,side:'NO',contracts:8.1,basis:-1.54,
    sold:3.85,fees:.0673,proceeds:1.9347,limit:.52});
  assert.deepEqual(rows[1],{ticker:second,side:'NO',contracts:4.25,basis:-1.54,
    sold:0,fees:0,proceeds:0,limit:null});
  assert.doesNotMatch(JSON.stringify(changes({},sample,now)),/"basis"|"paper"/);
  f.orders.push({ticker:second});
  assert.deepEqual((await liveSignals({})).paper,[]);
  f.orders=[];
  f.books[first].fetched_at=stamp(-25000);
  assert.deepEqual((await liveSignals({})).paper,[]);
});
