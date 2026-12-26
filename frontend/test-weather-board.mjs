import assert from 'node:assert/strict';
import test from 'node:test';
import { priceWeatherContract, localDay, CITIES, weatherConflict } from './src/weatherOdds.ts';
import { screenWeather } from './src/pickQuality.ts';
import { weatherItem, weatherLeaders, topGaps, weatherGap, weatherEstimate, weatherResearch } from './src/weatherBoard.ts';

const now = Date.parse('2026-12-21T17:06Z');
const stamp = new Date(now).toISOString();
const event = 'KXHIGHMIA-26DEC21';
const close = '2026-12-22T04:59:00Z';

function fixture({bid=.45, ask=.46, probability=.6}={}) {
  const source = [
    ['T74','less',null,74,0,.01,.001],
    ['B74.5','between',74,75,.01,.02,.004],
    ['B76.5','between',76,77,.23,.25,.4*(.99-probability)],
    ['B78.5','between',78,79,bid,ask,probability],
    ['B80.5','between',80,81,.21,.23,.6*(.99-probability)],
    ['T81','greater',81,null,0,.01,.005],
  ];
  const markets = source.map(([id,strike_type,floor_strike,cap_strike,b,a])=>({
    ticker:event+'-'+id, event_ticker:event, strike_type, floor_strike, cap_strike,
    yes_bid:String(b), yes_ask:String(a), no_bid:(1-a).toFixed(4), no_ask:(1-b).toFixed(4),
    status:'active', close_time:close, fetched_at:stamp, is_stale:false,
  }));
  const contracts = markets.map((m,i)=>({...priceWeatherContract(m,source[i][6]),status:'active',close_time:close}));
  const input = {
    minute_board:{markets,high_f:76.5},validation:{status:'research_only'},event, retrieved:stamp, quotes_fetched_at:stamp,
    city:{key:'mia',station:'KMIA'}, climate_day:{start:'2026-12-21T05:00Z',end:'2026-12-22T05:00Z'},
    model:{over:false, readings:'minuteTemp', current:{time:stamp,f:76,source:'minuteTemp'},running_high:{lo:76,hi:77},
      forecast:{models:11,mu:78,sigma:2}},contracts,
  };
  function check(m=markets[3],error=null,at=now) {
    const screened=screenWeather(input,error,m,at);
    return weatherItem(m,screened,false,at);
  }
  return {input,markets,check};
}

test('research uses the correct ask and costs for both directions and supplies no order side',()=>{
  const yes=fixture(),no=fixture({probability:.32});
  assert.equal(yes.check().line.kind,'watch');
  assert.equal(yes.check().line.difference,.115);
  assert.equal(no.check().line.difference,.105);
  assert.equal('side' in no.check().line,false);
  assert.ok(no.check().rank>no.check(no.markets[0]).rank);
  assert.equal(fixture({probability:.515}).check().line.difference,.03);
  for (const args of [{probability:.51499},{ask:.49},{bid:.04,ask:.05,probability:.2},{bid:.91,ask:.92,probability:.74}])
    assert.equal(fixture(args).check().line,undefined);
});

test('a watch comparison is withdrawn on refresh failure, price drift, expiry or wrong event evidence',()=>{
  const {check,markets}=fixture();
  assert.equal(check(markets[3],'offline').line,undefined);
  assert.equal(check(markets[3],null,now+90000).line,undefined);
  for (const patch of [{is_stale:true},{yes_bid:'.41'},{event_ticker:'OTHER'},{yes_ask:'.47'},{no_bid:'0.01'}])
    assert.equal(check({...markets[3],...patch}).line,undefined);
  for (const change of [
    d=>{d.validation=undefined},d=>{d.city.station='KLAX'},d=>{d.model.minute_high_conflict={source:'DSM',rounded:79,report:78}},
    d=>{d.contracts[1].conflict=true},d=>{d.contracts[3].no_bid=.1},d=>{d.contracts.pop()},
    d=>{d.contracts[0].ticker=d.contracts[1].ticker},d=>{d.contracts[0].model_yes=.3},
    d=>{d.contracts[0].cap_strike=72},d=>{d.contracts[0].close_time='2026-12-22T05:59:00Z'},
  ]) {
    const t=fixture();change(t.input);assert.equal(t.check().line,undefined,String(change));
  }
});

test('only qualified picks get a side and a held station cannot appear on either list',()=>{
  const {input,check}=fixture();
  input.validation.status='validated';
  const verified=check();
  assert.equal(verified.line.kind,'pick');
  assert.equal(verified.line.side,'YES');
  const {watch,picks}=weatherLeaders([fixture().check(),verified]);
  assert.deepEqual(watch,[]);
  assert.deepEqual(picks,[verified.line]);
  input.model.minute_high_conflict={source:'DSM',rounded:79,report:78};
  assert.equal(check().status,'conflict');
  assert.deepEqual(weatherLeaders([check()]),{watch:[],picks:[]});
});

test('shortlist prefers today, ranks by gap after costs, and limits research to three cities',()=>{
  const make = (city,difference,today=true)=>({line:{...fixture().check().line,city,difference,today,minuteTemp:false}});
  const items=[make('mia',.1),make('chi',.19,false),make('mia',.21,false),make('chi',.18),make('lax',.12),make('nyc',.09)];
  assert.deepEqual(weatherLeaders(items).watch.map(l=>l.city),['chi','lax','mia']);
});

test('MinuteTemp direction is specific to today, a verified ladder, and a fresh private high',()=>{
  const yes=fixture(), no=fixture({probability:.32});
  no.input.contracts[3].without_minutetemp_yes=0;
  assert.equal(yes.check().gap.lean,'YES');
  assert.equal(no.check().gap.lean,'NO');
  assert.equal(no.check().gap.evidence.publicYes,0);
  assert.equal(no.check().gap.ask,.55);
  assert.equal(no.check().gap.net,.105);
  for(const change of [
    d=>d.model.public_high_conflict=true, d=>delete d.minute_board, d=>d.minute_board.high_f=75, d=>d.minute_board.markets.pop(),
    d=>d.model.readings='NWS', d=>d.model.current.source='NWS',
    d=>d.model.current.time='2026-12-21T17:06:01Z', d=>d.model.current.time='2026-12-21T16:46:00Z',
    d=>d.minute_board.markets[1].event_ticker='WRONG', d=>d.validation.status='other',
  ]) {
    const t=fixture();change(t.input);assert.equal(t.check().gap,undefined,String(change));
  }
  assert.equal(localDay(CITIES.lax,Date.parse('2026-12-22T07:59:00Z')).event,'KXHIGHLAX-26DEC21');
  assert.equal(localDay(CITIES.lax,Date.parse('2026-12-22T08:00:00Z')).event,'KXHIGHLAX-26DEC22');
});

test('top five distinct tickers include related brackets, deterministic ties and no filler',()=>{
  const gap=fixture().check().gap;
  const rows=[.04,.08,.05,.08,.10,.12,.08].map((net,i)=>({...gap,net,ticker:'KXHIGHMIA-26DEC21-'+i}));
  const input=[...rows.reverse(),rows[1]];
  assert.deepEqual(topGaps(input).map(r=>r.ticker.at(-1)),['5','4','1','3','6']);
  assert.deepEqual(topGaps([gap,gap]),[gap]);
  assert.equal(weatherGap(.32,.45,.46,.57),null);
  assert.equal(weatherGap(.32,.45,.49,.55),null);
  assert.equal(weatherGap(.32,.45,.46,.55).lean,'NO');
});

test('decimal boundaries trigger the favorite and conflict guards',()=>{
  assert.equal(weatherGap(.75,.8996,.9004,.1004),null);
  assert.equal(weatherGap(null,.41,.42,.59),null);
  assert.equal(weatherConflict(.7,.3,{}),true);
  assert.equal(weatherConflict(.7,.3001,{}),false);
  assert.equal(weatherConflict(.7,.45,{peakPassed:true}),true);
});

test('Chicago 43–44°F compares two asks, deducts costs and never fills a PASS slot',()=>{
  const value=weatherEstimate(.241,.32,.33,.68);
  assert.deepEqual([value.lean,value.pass,value.yes.net,value.no.net,value.no.cost],['NO',null,-.114,.054,.705]);
  for(const [p,bid,ask,noAsk,reason] of [
    [.515-.00001,.45,.46,.55,/below the 3¢/],
    [.45,.45,.46,.55,/Neither side/],
    [.7,.45,.50,.55,/spread/],
    [.185,.06,.07,.94,/favorite/],
  ]){
    assert.match(weatherEstimate(p,bid,ask,noAsk).pass,reason);
    assert.equal(weatherGap(p,bid,ask,noAsk),null);
  }
});

test('a public-only replay is optional, while verified terms and a current station match are mandatory',()=>{
  const {markets,input}=fixture();
  const m=markets[3];
  const compare=()=>weatherResearch(m.ticker,screenWeather(input,null,m,now),now);
  assert.equal(compare().source,'MinuteTemp');
  assert.equal(compare().estimate.net,.115);
  input.terms_verified=false;
  input.terms_hold='Unsupported settlement rule.';
  assert.equal(compare().hold,input.terms_hold);
  input.terms_verified=true;
  delete input.minute_board;
  assert.equal(compare().estimate,undefined);
  input.model.readings='NWS';
  assert.equal(compare().estimate,undefined);
  input.model.current.source='NWS';
  assert.equal(compare().source,'NWS');
  assert.equal(compare().estimate.net,.115);
  assert.equal(weatherItem(m,screenWeather(input,null,m,now),false,now).gap,undefined);
  input.model.public_high_conflict=true;
  assert.equal(compare().estimate,undefined);
});

test('a future forecast cannot reuse the current MinuteTemp high or make the live Top 5',()=>{
  const {markets,input}=fixture();
  const tomorrow = Date.parse(input.climate_day.start) - 3600000;
  const m={...markets[3],fetched_at:new Date(tomorrow).toISOString()};
  input.retrieved=input.quotes_fetched_at=m.fetched_at;
  input.terms_verified=true;
  input.model.readings=null;
  input.model.current.time=m.fetched_at;
  delete input.minute_board;
  const screen=screenWeather(input,null,m,tomorrow);
  assert.equal(weatherResearch(m.ticker,screen,tomorrow).source,'Day-ahead');
  assert.equal(weatherItem(m,screen,false,tomorrow).gap,undefined);
});
