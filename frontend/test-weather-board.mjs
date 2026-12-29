import assert from 'node:assert/strict';
import test from 'node:test';
import { priceWeatherContract, localDay, CITIES, weatherConflict } from './src/weatherOdds.ts';
import { screenWeather } from './src/pickQuality.ts';
import { disputedDayAhead, weatherItem, weatherLeaders, temperatureLeaders, topGaps, weatherGap, weatherEstimate, weatherResearch, heldWeather } from './src/weatherBoard.ts';
import { holdingSnapshot } from './src/holdingMath.ts';

const now = Date.parse('2026-12-21T17:06Z');
const stamp = new Date(now).toISOString();

function fixture({bid=.45, ask=.46, probability=.6, city=CITIES.mia, ahead=false}={}) {
  const {event,day} = localDay(city,now+(ahead ? 86400000 : 0));
  const close = new Date(day.end-60000).toISOString();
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
    ...(!ahead && {minute_board:{markets,high_f:76.5}}),
    terms_verified:true,validation:{status:'research_only'},event, retrieved:stamp, quotes_fetched_at:stamp,
    city:{key:city.key,station:city.station}, climate_day:{start:new Date(day.start).toISOString(),end:new Date(day.end).toISOString()},
    model:{over:false, readings:ahead ? null : 'minuteTemp', current:ahead ? null : {time:stamp,f:76,source:'minuteTemp'},
      running_high:ahead ? null : {lo:76,hi:77},
      forecast:{models:11,mu:78,sigma:2}},contracts,
  };
  function check(m=markets[3],error=null,at=now) {
    const screened=screenWeather(input,error,m,at);
    return weatherItem(m,screened,false,at);
  }
  return {input,markets,check};
}

test('a held forecast survives a one-sided book or price drift without reviving a quote or pick',()=>{
  for (const ahead of [true,false]) {
    const {input,markets}=fixture({ahead});
    const listed=markets[3];
    for (const market of [{...listed,is_stale:true},{...listed,yes_ask:'.47',no_bid:'.53'},markets[0]]) {
      const {ticker}=market;
      const data=screenWeather(input,null,market,now);
      assert.deepEqual(heldWeather(ticker,data,now),{
        source:ahead?'Day-ahead':'MinuteTemp',yes: ticker === listed.ticker ? .6 : .001,
      });
      assert.equal(weatherResearch(ticker,data,now).estimate,undefined);
      assert.equal(weatherItem(market,data,false,now).line,undefined);
      assert.equal(holdingSnapshot({ticker,weather:true,data,market,now}).state,'unavailable');
    }
  }
});

test('no bid never relaxes the held station, event, forecast, conflict or close checks',()=>{
  const {input,markets}=fixture();
  const m=markets[0];
  const read=(raw,market=m,error=null,at=now)=>heldWeather(m.ticker,screenWeather(raw,error,market,at),at);
  assert.equal(read(input).yes,.001);
  assert.equal(read(input,undefined,'offline'),null);
  assert.equal(read(input,m,null,now+90000),null);
  for(const patch of [{status:'paused'},{ticker:'OTHER'},{event_ticker:'OTHER'},{close_time:stamp}])
    assert.equal(read(input,{...m,...patch}),null);
  for(const change of [
    d=>delete d.terms_verified,d=>delete d.minute_board,d=>delete d.model.forecast,
    d=>d.validation.status='unknown',d=>d.city.station='KLAX',d=>d.model.over=true,
    d=>d.model.current.time='2026-12-21T16:46:00Z',d=>d.model.public_high_conflict=true,
    d=>d.contracts.pop(),d=>d.contracts[0].conflict=true,d=>d.contracts[3].conflict=true,
    d=>d.contracts[0].status='closed',d=>d.contracts[0].model_yes=null,d=>d.contracts[1].model_yes=.5,
  ]) {
    const copy=structuredClone(input);
    change(copy);
    assert.equal(read(copy),null,String(change));
  }
});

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

test('a lean needs a modeled win chance over 50%, and higher chances rank first',()=>{
  const underdog=weatherEstimate(.215,.14,.15,.86);
  assert.equal(underdog.lean,'NO');
  assert.equal(underdog.chance,.785);
  assert.ok(underdog.pass);
  assert.equal(weatherGap(.215,.14,.15,.86),null);
  assert.match(weatherEstimate(.5,.45,.46,.55).pass,/does not favor this side/);
  const gap=fixture().check().gap;
  const rows=[
    {...gap,chance:.61,net:.20,ticker:'KXHIGHMIA-26DEC21-low'},
    {...gap,chance:.82,net:.04,ticker:'KXHIGHMIA-26DEC21-high'},
    {...gap,chance:.82,net:.09,ticker:'KXHIGHMIA-26DEC21-tie'},
  ];
  assert.deepEqual(topGaps(rows).map(r=>r.ticker.split('-').at(-1)),['tie','high','low']);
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
    [.185,.06,.07,.94,/Neither side/],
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
  const nws=weatherItem(m,screenWeather(input,null,m,now),false,now);
  assert.deepEqual(temperatureLeaders([nws]),{live:[],ahead:[]});
  assert.deepEqual(weatherLeaders([nws]).watch,[nws.line]);
  input.model.public_high_conflict=true;
  assert.equal(compare().estimate,undefined);
});

test('a private MinuteTemp hold blocks live and day-ahead estimates across all six brackets',()=>{
  for (const ahead of [false,true]) {
    const {input,markets,check}=fixture({ahead});
    if (!ahead) {
      delete input.minute_board;
      input.model.readings=input.model.current.source='NWS';
    }
    assert.ok(check().line);
    input.minute_hold=ahead?'Waiting for MinuteTemp history.':'Waiting for a fresh MinuteTemp high.';
    const data=screenWeather(input,null,undefined,now);
    for (const market of markets) {
      assert.deepEqual(weatherResearch(market.ticker,data,now),{hold:input.minute_hold});
      assert.equal(heldWeather(market.ticker,data,now),null);
      assert.equal(check(market).line,undefined);
    }
    assert.deepEqual(temperatureLeaders(markets.map(m=>check(m))),{live:[],ahead:[]});
    input.minute_hold='';
    assert.ok(check().line);
  }
});

test('day-ahead gaps use the correct ask and costs without implying an observed high or a trade',()=>{
  const {markets,input,check}=fixture({ahead:true,probability:.32});
  const m=markets[3];
  assert.equal(weatherResearch(m.ticker,screenWeather(input,null,m,now),now).source,'Day-ahead');
  const item=check();
  assert.equal(item.gap,undefined);
  assert.equal(item.line.kind,'watch');
  assert.equal(item.line.minuteTemp,false);
  assert.equal(item.line.today,false);
  assert.equal('side' in item.line,false);
  const gap=item.forecastGap;
  assert.deepEqual([gap.lean,gap.ask,gap.cost,gap.net],['NO',.55,.575,.105]);
  assert.equal(gap.observed,undefined);
  assert.equal(gap.evidence.high,undefined);
  assert.equal(gap.evidence.date,'2026-12-22');
  assert.equal(gap.evidence.forecast,78);
  assert.equal(gap.evidence.adjusted,0);
  assert.equal(gap.evidence.publicYes,undefined);
  assert.deepEqual(temperatureLeaders([item]),{live:[],ahead:[gap]});
  assert.deepEqual(weatherLeaders([item]),{watch:[],picks:[]});
});

test('only a supported station with a plausible adjustment count can report MinuteTemp forecast evidence',()=>{
  const {input,check}=fixture({ahead:true});
  input.model.minute_adjusted_models=3;
  assert.equal(check().forecastGap.evidence.adjusted,3);
  assert.equal(check().forecastGap.evidence.publicYes,undefined);
  input.contracts[3].without_minutetemp_yes=0;
  assert.equal(check().forecastGap.evidence.publicYes,0);
  assert.equal(check().forecastGap.lean,'YES');
  assert.equal(check().forecastGap.net,.115);
  for (const count of [undefined,0,-1,1.5,'3',12]) {
    input.model.minute_adjusted_models=count;
    const {evidence}=check().forecastGap;
    assert.equal(evidence.adjusted,0);
    assert.equal(evidence.publicYes,undefined);
  }
  const publicOnly=fixture({ahead:true,city:CITIES.aus});
  publicOnly.input.model.minute_adjusted_models=3;
  publicOnly.input.contracts[3].without_minutetemp_yes=.5;
  const {evidence}=publicOnly.check().forecastGap;
  assert.equal(evidence.adjusted,0);
  assert.equal(evidence.publicYes,undefined);
});

test('day-ahead forecasts reject current observations, stale data, unverified terms and conflicting prices',()=>{
  const live=fixture().input;
  for (const change of [
    d=>d.model.running_high=live.model.running_high, d=>d.model.readings='minuteTemp', d=>d.model.current=live.model.current,
    d=>d.terms_verified=false, d=>delete d.terms_verified, d=>d.contracts[1].conflict=true, d=>d.contracts.pop(),
    d=>d.retrieved=new Date(now-90000).toISOString(), d=>d.quotes_fetched_at=new Date(now-90000).toISOString(),
    d=>d.quotes_fetched_at=new Date(now+1000).toISOString(),
  ]) {
    const t=fixture({ahead:true});
    t.input.model.minute_adjusted_models=3;
    change(t.input);
    assert.deepEqual(temperatureLeaders([t.check()]),{live:[],ahead:[]},String(change));
  }
  const {markets,check}=fixture({ahead:true});
  assert.equal(check({...markets[3],is_stale:true}).forecastGap,undefined);
  assert.equal(check({...markets[3],yes_ask:'.47',no_bid:'.53'}).forecastGap,undefined);
  assert.equal(check(markets[3],'offline').forecastGap,undefined);
  assert.equal(check(markets[3],null,now+90000).forecastGap,undefined);
});

test('the forecast ranking lasts only until station midnight and never rolls over into an observation',()=>{
  const {markets,input,check}=fixture({ahead:true});
  const start=Date.parse(input.climate_day.start);
  function at(time) {
    input.retrieved=input.quotes_fetched_at=new Date(time).toISOString();
    return check({...markets[3],fetched_at:input.retrieved},null,time);
  }
  assert.equal(at(start-86400001).forecastGap,undefined);
  assert.ok(at(start-86400000).forecastGap);
  assert.ok(at(start-1).forecastGap);
  assert.deepEqual(temperatureLeaders([at(start)]),{live:[],ahead:[]});
});

test('live and day-ahead Top 5 rank independently by net gap with no duplicates, PASS or stale filler',()=>{
  const live=fixture().check(), ahead=fixture({ahead:true,probability:.32}).check();
  const pass=fixture({ahead:true,probability:.51}).check();
  const stale=fixture().check(undefined,null,now+90000);
  assert.equal(live.gap.observed,stamp);
  assert.equal(live.gap.evidence.high,76.5);
  assert.equal(live.forecastGap,undefined);
  const forecasts=[.04,.06,.05,.09,.07,.08].map((net,i)=>({
    forecastGap:{...ahead.forecastGap,net,ticker:'KXHIGHMIA-26DEC22-'+i},
  }));
  const ranked=temperatureLeaders([live,live,ahead,ahead,pass,stale,...forecasts]);
  assert.deepEqual(ranked.live,[live.gap]);
  assert.deepEqual(ranked.ahead.map(r=>r.net),[.105,.09,.08,.07,.06]);
  assert.deepEqual(temperatureLeaders([pass,stale]),{live:[],ahead:[]});
});

test('price-only scenarios require a complete day-ahead model with verified history',()=>{
  const {input,markets}=fixture({ahead:true,probability:.19});
  input.contracts[3].conflict=true;
  input.model.minute_adjusted_models=2;
  const m=markets[3];
  const read=(d,err=null,at=now)=>disputedDayAhead(m.ticker,screenWeather(d,err,m,at),at);
  assert.equal(read(input),.19);
  assert.equal(heldWeather(m.ticker,screenWeather(input,null,m,now),now),null);
  assert.equal(read(input,'offline'),null);
  assert.equal(read(input,null,now+90000),null);
  for (const edit of [d=>d.model.public_high_conflict=true,d=>d.model.minute_high_conflict={},
    d=>d.model.minute_adjusted_models=0,d=>d.terms_verified=false,d=>d.city.station='KLAX',
    d=>d.minute_hold='MinuteTemp evidence unavailable.',
    d=>d.contracts.pop(),d=>d.contracts[3].gap=.95,d=>d.contracts[3].status='closed']) {
    const d=structuredClone(input);
    edit(d);
    assert.equal(read(d),null,String(edit));
  }
});
