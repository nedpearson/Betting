import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';

const hook=registerHooks({resolve(name,context,next){
  return next(['../src/minuteEvidence.js','../src/weatherOdds.js','./weatherOdds.js'].includes(name)
    ? name.slice(0,-3)+'.ts' : name,context);
}});
const {weatherRequest,validWeather,observationHealth,privateWeatherHealth} =
  await import('./api/_weatheredge.ts').finally(()=>hook.deregister());
test('fixed allowlisted same-origin weather routes',()=>{assert.equal(weatherRequest({method:'GET',query:{city:'__proto__'}}),null);assert.equal(weatherRequest({method:'GET',query:{city:'nyc',action:'ticket'}}),null);assert.equal(weatherRequest({method:'POST',query:{city:'nyc',action:'ticket'},headers:{host:'betting.bridgebox.ai',origin:'https://evil.test'}}),null);assert.equal(weatherRequest({method:'GET',query:{city:'nyc',action:'audit'}}).url,'https://weatheredge.bridgebox.ai/api/minutetemp?city=nyc&action=audit')});
test('station mismatches and fake certification rejected',()=>{assert.equal(validWeather({station:'KMDW',status:'RETROSPECTIVE_NOT_CERTIFIED',models:[],independent_observation_days:2},'audit','KNYC'),false);assert.equal(validWeather({station:'KNYC',status:'CERTIFIED',models:[],independent_observation_days:2},'audit','KNYC'),false);assert.equal(validWeather({station:'KNYC',ticket:'abc'},'ticket','KNYC'),true)});

const sample=(retrieved,time,extra={})=>({
  station:'KNYC',state:'personal_research',models:[],errors:[],retrieved,
  observation:{time,temperature_f:52,day:'2026-12-30',day_mode:'nws_climate_day',...extra},
});
test('KNYC probe rejects bad station, day, time or retrieval even when the point appears recent',()=>{
  const retrieved='2026-12-30T07:00:00Z',now=Date.parse(retrieved);
  const point=sample(retrieved,'2026-12-30T06:45:00Z');
  assert.equal(observationHealth(point,now).state,'CONNECTED');
  for(const extra of [{station:'KMIA'},{station_id:'KLAX'},{day:'2026-12-29'},
    {day_mode:'utc'},{time:'2026-12-30T07:01:00Z'},{temperature_f:null}]) {
    assert.equal(observationHealth(sample(retrieved,point.observation.time,extra),now).state,'DEGRADED');
  }
  for(const retrieved of ['2026-12-30T06:49:59Z','2026-12-30T07:00:03Z','2026-12-30T07:00:00']){
    assert.equal(observationHealth({...point,retrieved},now).state,'DEGRADED');
  }
  assert.equal(observationHealth(sample(retrieved,'2026-12-30T05:29:59Z'),now).state,'STALE');
  assert.equal(observationHealth({},now).age_sec,null);
});

test('the last report before standard midnight proves connectivity only during valid rollover',()=>{
  const retrieved='2026-12-30T05:25:00Z',now=Date.parse(retrieved);
  const point=sample(retrieved,'2026-12-30T04:51:00Z',{high_f:null});
  const row=observationHealth(point,now);
  assert.equal(row.state,'CONNECTED');
  assert.equal(row.last_error,null);
  assert.match(row.description,/awaiting/);
  assert.equal(row.age_sec,34*60);
  assert.equal(row.last_source_ts,point.observation.time);
  for(const extra of [{day:'2026-12-28'},{station:'KMIA'},{day_mode:'utc'}]){
    assert.equal(observationHealth(sample(retrieved,point.observation.time,extra),now).state,'DEGRADED');
  }
});

test('cached probe ages the source, rechecks retrieval and midnight, and normalizes small receipt skew',async t=>{
  const req={headers:{'x-vercel-oidc-token':'test'}};
  let now=Date.parse('2026-12-30T04:59:50Z'),calls=0;
  let data=sample('2026-12-30T04:59:51Z','2026-12-30T04:51:00Z',{day:'2026-12-29'});
  t.mock.method(Date,'now',()=>now);
  t.mock.method(globalThis,'fetch',async()=>{ calls++;return Response.json(data); });
  const probe=()=>privateWeatherHealth(req);
  assert.equal((await probe()).state,'CONNECTED');
  now+=10000;
  assert.equal((await probe()).state,'DEGRADED');
  assert.equal(calls,2);
  now=Date.parse('2026-12-30T06:00:00Z');
  data=sample('2026-12-30T05:50:10Z','2026-12-30T05:45:00Z');
  assert.equal((await probe()).state,'CONNECTED');
  now+=10000;
  assert.equal((await probe()).state,'CONNECTED');
  assert.equal(calls,3);
  now++;
  assert.equal((await probe()).state,'DEGRADED');
  assert.equal(calls,4);
  now=Date.parse('2026-12-30T06:20:59Z');
  data=sample('2026-12-30T06:20:59Z','2026-12-30T04:51:00Z');
  assert.equal((await probe()).state,'CONNECTED');
  now+=1000;
  assert.equal((await probe()).state,'STALE');
  assert.equal(calls,5);
  now=Date.parse('2026-12-30T07:00:00Z');
  data=sample('2026-12-30T07:00:00Z','2026-12-30T05:30:00Z');
  assert.equal((await probe()).state,'CONNECTED');
  now+=1000;
  const stale=await probe();
  assert.equal(stale.state,'STALE');
  assert.equal(stale.age_sec,5401);
  assert.equal(calls,6);
});
