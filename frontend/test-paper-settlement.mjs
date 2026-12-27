import test from 'node:test';
import assert from 'node:assert/strict';
import { paperSettlement } from './api/_paper_settlement.ts';

const now = Date.parse('2026-12-27T15:00:00Z');
const event = 'KXHIGHCHI-26DEC26', ticker = event+'-B43.5';
const terms = phrase => 'If the maximum temperature recorded at Chicago (CLIMDW) for Dec 26, 2026, is '+
  phrase+'° fahrenheit according to The Weather Company, then the market resolves to Yes.';
const market = {
  ticker, event_ticker:event, series_ticker:'KXHIGHCHI', market_type:'binary', notional_value_dollars:'1.0000',
  close_time:'2026-12-27T05:59:00Z', settlement_ts:'2026-12-27T08:01:03.456789Z', status:'finalized',
  strike_type:'between', floor_strike:43, cap_strike:44, rules_primary:terms('between 43-44'),
  expiration_value:'44.0000', result:'yes', settlement_value_dollars:'1.0000',
};
function setup(t) {
  const state = { response:()=>Response.json({market}), calls:[] };
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    state.calls.push({url,init});
    return state.response();
  });
  return state;
}

test('settlement reads one exact public market with a two-second deadline and no credentials',async t=>{
  const f=setup(t), timeouts=t.mock.method(AbortSignal,'timeout');
  assert.equal(await paperSettlement(ticker,now),'YES');
  assert.equal(f.calls.length,1);
  const [{url,init}]=f.calls;
  assert.equal(url,'https://external-api.kalshi.com/trade-api/v2/markets/'+ticker);
  assert.deepEqual(init,{method:'GET',cache:'no-store',credentials:'omit',redirect:'error',signal:init.signal});
  assert.ok(init.signal instanceof AbortSignal);
  assert.deepEqual(timeouts.mock.calls.map(c=>c.arguments[0]),[2000]);
});

test('whole-degree bracket endpoints are inclusive, both tails exclusive, including negative strikes',async t=>{
  const f=setup(t);
  for (const [suffix,strike_type,floor_strike,cap_strike,phrase,high,yes] of [
    ['B43.5','between',43,44,'between 43-44',43,true],
    ['B43.5','between',43,44,'between 43-44',45,false],
    ['B-2.5','between',-3,-2,'between -3--2',-3,true],
    ['T-3','less',null,-3,'less than -3',-3,false],
    ['T-3','less',null,-3,'less than -3',-4,true],
    ['T50','greater',50,null,'greater than 50',50,false],
    ['T50','greater',50,null,'greater than 50',51,true],
  ]) {
    const id=event+'-'+suffix;
    f.response=()=>Response.json({market:{...market,ticker:id,strike_type,floor_strike,cap_strike,
      rules_primary:terms(phrase),expiration_value:String(high),result:yes?'yes':'no',
      settlement_value_dollars:yes?'1.0000':'0.0000',settlement_value:yes?100:0}});
    assert.equal(await paperSettlement(id,now),yes?'YES':'NO');
  }
});

test('unsupported, malformed, impossible and not yet complete climate days make no request',async t=>{
  const f=setup(t);
  for (const id of [null,{},'',event,'KXLOWCHI-26DEC26-B43.5','KXHIGHXYZ-26DEC26-B43.5',
    'KXHIGHCHI-26FEB29-B43.5','KXHIGHCHI-26DEC00-B43.5','KXHIGHCHI-26DEC27-B43.5',
    ticker+'?x',ticker+'/orders',event+'-T-0',event+'-B04.5',event+'-B44.7',event+'-T4.5']) {
    assert.equal(await paperSettlement(id,now),null);
  }
  for (const time of [NaN,Infinity,Date.parse('2026-12-27T05:59:59Z')])
    assert.equal(await paperSettlement(ticker,time),null);
  assert.equal(f.calls.length,0);
});

test('mismatched identity, terms, date, payout or reported outcome stays pending',async t=>{
  const f=setup(t);
  for (const patch of [
    {ticker:event+'-B45.5'},{event_ticker:'KXHIGHCHI-26DEC25'},{series_ticker:'KXHIGHNY'},
    {market_type:'scalar'},{status:'determined'},{status:'closed'},{status:'disputed'},
    {notional_value_dollars:undefined},{notional_value_dollars:'10.0000'},{notional_value:1},
    {settlement_value_dollars:'0.0000'},{settlement_value_dollars:'0.5000'},{settlement_value_dollars:null},
    {settlement_value:0},{result:'no'},{result:'scalar'},{expiration_value:'45'},{expiration_value:'43.5'},
    {expiration_value:''},{expiration_value:null},{strike_type:'greater'},{floor_strike:42},{cap_strike:45},
    {close_time:'2026-12-27T04:59:00Z'},{close_time:'2026-12-27T05:59:00'},
    {settlement_ts:'2026-12-27T05:59:30Z'},{settlement_ts:'2026-12-27T15:00:01Z'},
    {settlement_ts:'2026-12-27T07:00:00'},{settlement_ts:'garbage'},{settlement_ts:null},
    {rules_primary:undefined},{rules_primary:market.rules_primary.replace('CLIMDW','CLINYC')},
    {rules_primary:market.rules_primary.replace('Dec 26','Dec 25')},{rules_primary:terms('between 44-45')},
  ]) {
    f.response=()=>Response.json({market:{...market,...patch}});
    assert.equal(await paperSettlement(ticker,now),null,Object.keys(patch)[0]);
  }
});

test('HTTP, timeout, parsing and incomplete response failures return pending without retries',async t=>{
  const f=setup(t);
  for (const response of [()=>Response.json({market},{status:503}),()=>new Response('invalid'),
    ()=>Response.json({market,error:'unavailable'}),()=>Response.json({}),()=>{throw new Error('timeout');}]) {
    const before=f.calls.length;
    f.response=response;
    assert.equal(await paperSettlement(ticker,now),null);
    assert.equal(f.calls.length,before+1);
  }
});
