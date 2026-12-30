import {registerHooks} from 'node:module'
import assert from 'node:assert/strict'
import test from 'node:test'

const hook = registerHooks({resolve(s, context, next) {
  return next(s === './weatherOdds.js' ? './weatherOdds.ts' : s, context)
}})
const {displayTemperature, minuteReading, minuteHighCheck, minuteRanks, minuteRolloverAt} = await import('./src/minuteEvidence.ts').finally(()=>hook.deregister())
const day='2026-07-20', retrieved='2026-07-21T07:45:00Z', now=Date.parse(retrieved)
const report={date:day,type:'cli',max_f:64,issued:'2026-07-21T05:00:00Z'}
const obs={time:retrieved,high_f:64.6,day,day_mode:'nws_climate_day'}
const feed={station:'KLAX',state:'personal_research',retrieved,observation:obs,reports:[report],
  scores:[{model:'NWS Gridpoint Forecast',days:30,high_mae:1},{model:'DWD ICON',days:30,high_mae:1.2}]}
const row={model:'nws_gridpoint',mae_f:1.25,bias_f:0,matched_days:8,provider_days:28,conflicting_rows:2}
const audit={station:feed.station,status:'RETROSPECTIVE_NOT_CERTIFIED',noaa_station:'USW00023174',start:'2026-06-21',end:day,
  independent_observation_days:11,models:[row,{...row,model:'icon_global',mae_f:0.95,matched_days:9}]}

test('KNYC can report across standard midnight without carrying a reading or high into today',()=>{
  for(const month of ['12','07']){
    const current='2026-'+month+'-30', prior='2026-'+month+'-29'
    const time=current+'T04:51:00Z', retrieved=current+'T05:25:00Z', at=Date.parse(retrieved)
    const observation={time,day:current,day_mode:'nws_climate_day',temperature_f:40,high_f:null}
    const snapshot={...feed,station:'KNYC',retrieved,observation}
    for(const day of [prior,current]){
      const d={...snapshot,observation:{...observation,day,high_f:55}}
      assert.equal(minuteRolloverAt(d,'nyc',at),time)
      assert.equal(minuteReading(d,'nyc',at),null)
      assert.equal(minuteHighCheck(d,'nyc',at),null)
      assert.equal(displayTemperature(d,null,'nyc',at),null)
    }
    for(const change of [{time:current+'T03:55:00Z'},{time:current+'T05:00:00Z'},{time:current+'T04:51:00'},
      {station:'KLAX'},{station_id:'KMIA'},{day:'2026-06-20'},{day_mode:'utc'},{temperature_f:null},{time:null}]){
      assert.equal(minuteRolloverAt({...snapshot,observation:{...observation,...change}},'nyc',at),null)
    }
    for(const change of [{station:'KMIA'},{retrieved:current+'T05:14:59Z'},{retrieved:current+'T05:26:00Z'},{state:'bad'}])
      assert.equal(minuteRolloverAt({...snapshot,...change},'nyc',at),null)
    assert.equal(minuteRolloverAt({...snapshot,station:'KMIA'},'mia',at),null)
  }
})

test('a fresh point remains visible without a daily summary but can never certify a high',()=>{
  const bare={time:retrieved,temperature_f:0,station_id:'KLAX'}
  for(const change of [{},{day,high_f:null},{high_f:64},{day,high_f:-1}]) {
    const snapshot={...feed,observation:{...bare,...change}}
    assert.deepEqual(minuteReading(snapshot,'lax',now),{day,time:retrieved,temperature_f:0})
    assert.equal(minuteHighCheck(snapshot,'lax',now),null)
  }
  for(const change of [{station_id:'KMDW'},{station:'KMDW'},{day:'2026-07-21'},{day_mode:'utc'},
      {time:'2026-07-21T07:46:00Z'},{time:'2026-07-21T07:24:00Z'},{time:'2026-07-21T07:44:00'},{temperature_f:null}]) {
    assert.equal(minuteReading({...feed,observation:{...bare,...change}},'lax',now),null)
  }
})

test('the panel labels the freshest valid temperature and falls back to REST on a stale or absent stream',()=>{
  const time='2026-07-21T07:43:00Z', snapshot={...feed,observation:{day,time,temperature_f:61}}
  const live={time:retrieved,station_id:'KLAX',temperature_f:62}
  for(const stream of [null,{...live,station_id:'KMDW'},{...live,time:'2026-07-21T07:42:00Z'},
    {...live,time:'2026-07-21T07:46:00Z'},{...live,time:'2026-07-21T07:44:00'}]) {
    assert.deepEqual(displayTemperature(snapshot,stream,'lax',now),{source:'REST',time,temperature_f:61})
  }
  assert.deepEqual(displayTemperature(snapshot,live,'lax',now),{source:'Stream',time:retrieved,temperature_f:62})
  assert.equal(displayTemperature(snapshot,live,'lax',now+360000).source,'REST')
  assert.equal(displayTemperature(snapshot,live,'lax',now+601000),null)
  assert.equal(displayTemperature(null,live,'lax',now).source,'Stream')
  assert.equal(displayTemperature(null,null,'lax',now),null)
})

test('high comparison uses local standard time through summer and rejects future or cross-day data',()=>{
  assert.deepEqual(minuteHighCheck(feed,'lax',now),{high:64.6,rounded:65,source:'CLI',report:64})
  assert.equal(minuteHighCheck(feed,'nyc',now),null)
  for(const changes of [{time:'2026-07-21T07:46:00Z'},{time:'2026-07-21T07:24:00Z'},{day:'2026-07-21'},{time:'2026-07-21T07:44:00'},{high_f:null},{temperature_f:72},{temperature_f:null},{day_mode:'utc'}])
    assert.equal(minuteHighCheck({...feed,observation:{...obs,...changes}},'lax',now),null)
  for(const time of [now-1,now+601000,now+901000])assert.equal(minuteHighCheck(feed,'lax',time),null)
})
test('only latest same-day whole-degree CLI or DSM is compared, preserving zero',()=>{
  const rejected=[{type:'metar'},{station:'KMDW'},{max_f:null},{max_f:60.5},{issued:'2026-07-21T07:46:00Z'},{date:'2026-07-19'},{issued:null}].map(r=>({...report,...r}))
  assert.equal(minuteHighCheck({...feed,reports:rejected},'lax',now).report,null)
  const reports=[...rejected,{...report,issued:'2026-07-21T06:00:00Z',type:'dsm',max_f:0},report]
  assert.deepEqual(minuteHighCheck({...feed,reports},'lax',now),{high:64.6,rounded:65,source:'DSM',report:0})
})
test('audit sorts the independent subset while joining the provider by name and retaining coverage',()=>{
  const ranks=minuteRanks(feed,audit,'lax',now)
  assert.deepEqual(ranks.map(r=>[r.label,r.provider.mae,r.days,r.mae,r.unmatched,r.conflicts,r.bias]),
    [['DWD ICON',1.2,9,0.95,19,2,0],['NWS Gridpoint Forecast',1,8,1.25,20,2,0]])
  for(const changes of [{station:'KMIA'},{noaa_station:'USW00094728'},{start:'2026-06-20'},{end:'2026-07-19'},{status:'wrong'}])
    assert.equal(minuteRanks(feed,{...audit,...changes},'lax',now),null)
})
test('ambiguous names, missing data and impossible counts are never promoted to zero error',()=>{
  for(const m of [{mae_f:null},{mae_f:-1},{matched_days:0},{provider_days:5},{matched_days:12},{model:'unknown'}])
    assert.deepEqual(minuteRanks(feed,{...audit,models:[{...row,...m}]},'lax',now),[])
  assert.deepEqual(minuteRanks(feed,{...audit,models:[row,row]},'lax',now),[])
  const ranks=minuteRanks({...feed,scores:[...feed.scores,feed.scores[0]]},{...audit,models:[{...row,mae_f:0}]},'lax',now)
  assert.equal(ranks[0].provider,null)
  assert.equal(ranks[0].mae,0)
})
