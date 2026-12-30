import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {randomBytes} from 'node:crypto';
import {localDay,CITIES,priceWeatherContract} from './src/weatherOdds.ts';

const hook=registerHooks({resolve(specifier,context,next){
  try { return next(specifier,context); }
  catch (e) {
    if (e.code==='ERR_MODULE_NOT_FOUND' && specifier.endsWith('.js')) return next(specifier.slice(0,-3)+'.ts',context);
    throw e;
  }
}});
const {minuteScan}=await import('./api/_minute_paper.ts');
const {default:worker}=await import('./api/watch.ts');
hook.deregister();
const now=Date.parse('2026-12-30T04:00:15Z'), time=new Date(now).toISOString();
const today=localDay(CITIES.chi,now), next=localDay(CITIES.chi,today.day.end);
const book={observedAt:time,yes:{size:1,ask:.45},no:{size:1,ask:.57}};
function sample(plan=today) {
  const current=plan===today;
  return {
    event:plan.event,city:{station:'KMDW'},climate_day:{date:plan.day.date},terms_verified:true,
    minute_station:{day:today.day.date,time,temperature_f:45,high_f:46},quotes_fetched_at:time,
    minute_board:current?{}:null,
    model:{forecast:{},...(current?{current:{time,source:'minuteTemp'},readings:'minuteTemp'}:{minute_adjusted_models:2})},
    contracts:Array.from({length:6},(_,i)=>({ticker:plan.event+'-B'+(45+2*i)+'.5',
      status:'active',yes_ask:.45,yes_bid:.43,no_bid:.55,no_ask:.57,market_yes:.44,model_yes:.59,conflict:false,
      close_time:new Date(plan.day.end-60000).toISOString()})),
  };
}
const run=(data,depth=book,clock=()=>now)=>minuteScan('chi','oidc',async()=>data,async()=>depth,clock);

test('KNYC rollover reports the source timestamp without touching the book and resumes on today’s high',async t=>{
  const time='2026-12-30T04:51:00Z', stamp='2026-12-30T05:25:00Z';
  const at=Date.parse(stamp), ny=localDay(CITIES.nyc,at);
  const status={event:ny.event,city:{station:'KNYC'},minute_rollover_at:time};
  const never=async()=>assert.fail('unexpected order book');
  const probe=(patch,when=at)=>minuteScan('nyc','test',async()=>({...status,...patch}),never,()=>when);
  assert.deepEqual(await probe({}),{state:'HOLD',observedAt:time,tickets:[]});
  for(const patch of [{event:'KXHIGHNY-26DEC29'},{city:{station:'KLAX'}},{minute_rollover_at:stamp},
    {minute_rollover_at:time.slice(0,-1)},{minute_rollover_at:'2026-12-30T03:51:00Z'}])
    assert.deepEqual(await probe(patch),{state:'NO_FEED',observedAt:null,tickets:[]});
  assert.equal((await probe({},Date.parse(time)+5400000)).state,'NO_FEED');

  // Exercise the actual odds, bridge and collector through a missing Kalshi book.
  t.mock.method(Date,'now',()=>at);
  t.mock.method(globalThis,'fetch',async url=>url.startsWith('https://weatheredge.bridgebox.ai/') ?
    Response.json({state:'personal_research',station:'KNYC',models:[],errors:[],retrieved:stamp,
      observation:{day:ny.day.date,day_mode:'nws_climate_day',time,temperature_f:40,high_f:null}}) :
    new Response(null,{status:503}));
  assert.deepEqual(await minuteScan('nyc','test',undefined,never),{state:'HOLD',observedAt:time,tickets:[]});
  const d=sample();
  Object.assign(d,{event:ny.event,city:status.city,climate_day:{date:ny.day.date},quotes_fetched_at:stamp,
    minute_station:{day:ny.day.date,time:stamp,temperature_f:40,high_f:null}});
  d.model.current.time=stamp;
  d.contracts.forEach(c=>{c.ticker=c.ticker.replace(today.event,ny.event);c.close_time=new Date(ny.day.end-60000).toISOString()});
  assert.equal((await probe(d)).state,'NO_HIGH');
  d.minute_station.high_f=40;
  const scan=await minuteScan('nyc','test',async()=>d,async()=>({...book,observedAt:stamp}),()=>at);
  assert.equal(scan.state,'OK');
  assert.equal(scan.tickets.length,3);
});

test('three independent simulated lots require fresh post-decision depth and pay rounded fees plus slippage',async()=>{
  const data=sample();
  const scan=await run(data);
  assert.equal(scan.state,'OK');
  assert.deepEqual(scan.tickets.map(t=>[t.name,t.side,t.priceTicks,t.feeTicks]),[
    ['minute','YES',4500,200],['market','NO',5700,200],['gap','YES',4500,200]]);
  assert.equal(scan.tickets[0].ticker,today.event+'-B45.5');
  assert.equal(scan.tickets[2].priceTicks+scan.tickets[2].feeTicks+50,4750);
  data.contracts.forEach(c=>c.model_yes=.5049);
  assert.equal((await run(data)).tickets.length,2);
  data.contracts.forEach(c=>c.model_yes=.505);
  assert.equal((await run(data)).tickets.length,3);
  for (const bad of [null,{...book,observedAt:new Date(now-1000).toISOString()},
    {...book,yes:{ask:.45,size:.9},no:{ask:.58,size:2}}]) assert.equal((await run(data,bad)).state,'NO_DEPTH');
});
test('the gap bot vetoes the exact 90% favorite but accepts half a tick inside on either side',async()=>{
  for(const [bid,ask,model,expected] of [
    [8600,9400,.78,null], [8600,9401,.78,null], [8600,9399,.78,'NO'],
    [600,1400,.22,null], [599,1400,.22,null], [601,1400,.22,'YES'],
  ]){
    const d=sample();
    const price=ticks=>(ticks/10000).toFixed(4);
    // Use the real quote conversion: (0.86 + 0.94) / 2 is just below 0.90 in JS.
    d.contracts=d.contracts.map(c=>({...c,...priceWeatherContract({
      ticker:c.ticker,yes_bid:price(bid),yes_ask:price(ask),
      no_bid:price(10000-ask),no_ask:price(10000-bid),
    },model,{peakPassed:true})}));
    const scan=await run(d,{observedAt:time,yes:{size:1,ask:ask/10000},no:{size:1,ask:(10000-bid)/10000}});
    assert.deepEqual(scan.tickets.filter(t=>t.name!=='gap').map(t=>t.name),['minute','market']);
    assert.equal(scan.tickets.find(t=>t.name==='gap')?.side??null,expected,`${bid}/${ask}`);
  }
});
test('match the model to the same observation instant regardless of station timestamp formatting',async()=>{
  for(const stamp of ['2026-12-30T04:00:15Z','2026-12-30T04:00:15+00:00','2026-12-29T22:00:15-06:00']){
    const d=sample();
    d.minute_station.time=stamp;
    const scan=await run(d);
    assert.equal(scan.state,'OK');
    assert.equal(scan.tickets.length,3);
    assert.equal(scan.observedAt,stamp);
  }
  for(const stamp of [new Date(now-1).toISOString(),'invalid',undefined]){
    const d=sample();
    d.model.current.time=stamp;
    assert.deepEqual(await run(d),{state:'HOLD',observedAt:time,tickets:[]});
  }
});
test('no ticket on stale stations, missing highs, disagreement, invalid terms or quote expiry',async()=>{
  for (const change of [
    d=>delete d.minute_station, d=>d.minute_station.high_f=null, d=>d.minute_station.day=next.day.date,
    d=>d.minute_station.time=new Date(now-1200000).toISOString(),d=>d.model.public_high_conflict=true,
    d=>d.minute_hold='conflict',d=>d.terms_verified=false,d=>d.contracts.pop(),d=>d.model.current.source='NWS',
    d=>d.city.station='KORD',d=>d.quotes_fetched_at=new Date(now-15000).toISOString(),
    d=>d.contracts.forEach(c=>c.conflict=true),
  ]) {const d=sample();change(d);assert.deepEqual((await run(d)).tickets,[]);}
  const data=sample(); data.minute_station.high_f=null;
  assert.deepEqual(await run(data),{state:'NO_HIGH',observedAt:time,tickets:[]});
});
test('late-day fallback checks measured history for tomorrow without importing an observed high',async()=>{
  const d=sample(), other=sample(next);
  d.contracts.forEach(c=>c.yes_bid=0);
  const scan=()=>minuteScan('chi','oidc',async event=>event===today.event?d:other,async()=>book,()=>now);
  assert.equal((await scan()).tickets[0].ticker,next.event+'-B45.5');
  other.model.running_high={hi:46}; assert.equal((await scan()).state,'HOLD');
  delete other.model.running_high;other.model.minute_adjusted_models=0;
  assert.equal((await scan()).state,'HOLD');
  delete d.minute_station;assert.equal((await scan()).state,'NO_FEED');
});
test('worker rejects invalid or replayed minute nonces and never enters portfolio or paid paths',async t=>{
  const old={...process.env}; t.after(()=>{process.env=old;});
  const nonce=randomBytes(32).toString('hex');
  Object.assign(process.env,{VERCEL_ENV:'production',BOI_AUTH_URL:'https://fixture.supabase.co',
    BOI_AUTH_PUBLISHABLE_KEY:'fixture',BOI_MEMBER_GATE:randomBytes(32).toString('hex')});
  const ops=[];let used=false,unexpected=false;
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    if (url==='https://fixture.supabase.co/rest/v1/rpc/boi_minute_paper'){
      const {op,args}=JSON.parse(init.body);ops.push(op);
      if(op==='begin' && !used && args.token===nonce){used=true;return Response.json({runId:'one',city:'nyc',pending:[]});}
      if(op==='save'){
        assert.deepEqual(args,{runId:'one',state:'NO_FEED',observedAt:null,tickets:[],results:[]});
        return Response.json({ok:true});
      }
      return Response.json({error:'denied'});
    }
    if ((init?.method??'GET')!=='GET' || !/^https:\/\/(api.weather.gov\/|api.open-meteo.com\/|external-api.kalshi.com\/trade-api\/v2\/markets\?)/.test(url)) unexpected=true;
    return new Response(null,{status:503});
  });
  const post=async(body,host='betting.bridgebox.ai')=>{
    let status; await worker({method:'POST',headers:{host},body},{setHeader(){},
      status(n){status=n;return this;},json(d){assert.deepEqual(d,{ok:status===200});}});return status;
  };
  assert.equal(await post({minuteToken:'x'}),403);
  assert.equal(await post({minuteToken:nonce,token:nonce}),403);
  assert.equal(await post({minuteToken:nonce},'preview.invalid'),403);
  assert.deepEqual(ops,[]);
  assert.equal(await post({minuteToken:nonce}),200);
  assert.equal(await post({minuteToken:nonce}),403);
  assert.deepEqual(ops,['begin','save','begin']);assert.equal(unexpected,false);
});
