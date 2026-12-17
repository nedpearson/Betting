import test from 'node:test';import assert from 'node:assert/strict';
import {climateDay,cityForTicker,yesProbability,highCdf,highDistribution,priceContracts,parseNwsObservations,blendForecast} from './src/weatherOdds.ts';
const mia=cityForTicker('KXHIGHMIA-26DEC16-T67');
test('climate day is local standard midnight to midnight',()=>{const d=climateDay('KXHIGHMIA-26DEC16-T67',mia);assert.equal(d.date,'2026-12-16');assert.equal(new Date(d.start).toISOString(),'2026-12-16T05:00:00.000Z');assert.equal(new Date(d.end).toISOString(),'2026-12-17T05:00:00.000Z');assert.equal(cityForTicker('KXHIGHFOO-26DEC16'),null)});
test('brackets on whole-degree settlement sum to one and respect strike types',()=>{
 const d={obsLo:null,obsHi:null,mu:70,sigma:1.5};
 const brackets=[{strike_type:'less',cap_strike:67,floor_strike:null},...[67,69,71,73].map(f=>({strike_type:'between',floor_strike:f,cap_strike:f+1})),{strike_type:'greater',floor_strike:74,cap_strike:null}];
 const sum=brackets.reduce((a,b)=>a+yesProbability(b,d),0);assert.ok(Math.abs(sum-1)<1e-6,String(sum));
 assert.ok(yesProbability({strike_type:'between',floor_strike:69,cap_strike:70},d)>0.4);
 assert.equal(yesProbability({strike_type:'weird',floor_strike:1,cap_strike:2},d),null)});
test('observed high already above a cap makes YES impossible',()=>{const d={obsLo:70.7,obsHi:72.5,mu:69,sigma:1};assert.equal(yesProbability({strike_type:'less',cap_strike:67,floor_strike:null},d),0);assert.ok(highCdf(70,d)===0)});
test('5-minute whole-C obs get ±0.9F bounds, hourly tenths get tight bounds',()=>{const o=parseNwsObservations({features:[{properties:{timestamp:'2026-12-17T01:15:00Z',temperature:{value:22,unitCode:'wmoUnit:degC',qualityControl:'V'}}},{properties:{timestamp:'2026-12-17T00:53:00Z',temperature:{value:21.7,unitCode:'wmoUnit:degC',qualityControl:'V'}}},{properties:{timestamp:'2026-12-16T04:00:00Z',temperature:{value:30,unitCode:'wmoUnit:degC'}}}]},Date.parse('2026-12-16T05:00Z'),Date.parse('2026-12-17T05:00Z'),Date.parse('2026-12-17T01:20Z'));assert.equal(o.length,2);assert.ok(Math.abs(o[0].hi-o[0].lo-1.8)<1e-9);assert.ok(o[1].hi-o[1].lo<0.2)});
test('less time left shrinks uncertainty',()=>{const ms=[{id:'a',label:'a',max:70,mae:1.5,bias:0,biasSource:'default'},{id:'b',label:'b',max:71,mae:2,bias:0,biasSource:'default'}];assert.ok(blendForecast(ms,2).sigma<blendForecast(ms,20).sigma)});
test('end to end: Miami evening with a warm late reading',()=>{
 const now=Date.parse('2026-12-17T01:20:00Z');
 const nwsObservations={features:[{properties:{timestamp:'2026-12-17T00:55:00Z',temperature:{value:22,unitCode:'wmoUnit:degC',qualityControl:'V'}}},{properties:{timestamp:'2026-12-16T19:53:00Z',temperature:{value:19.4,unitCode:'wmoUnit:degC',qualityControl:'V'}}}]};
 const nwsHourly={properties:{periods:[20,21,22,23,0,1].map((h,i)=>({startTime:new Date(Date.parse('2026-12-17T01:00:00Z')+i*3600000).toISOString(),temperature:[69,69,70,70,70,71][i],temperatureUnit:'F'}))}};
 const minuteTemp={observation:{day:'2026-12-16',high_f:71.6},reports:[{type:'cli',date:'2026-12-16',max_f:68,min_f:61}],scores:[{model:'NWS Gridpoint Forecast',days:30,high_mae:1.29,high_bias:-0.63}]};
 const r=highDistribution({ticker:'KXHIGHMIA-26DEC16-B71.5',now,nwsObservations,nwsHourly,minuteTemp});
 assert.ok(r&&!r.over);assert.ok(r.hoursLeft>3.6&&r.hoursLeft<3.7);assert.ok(r.running.lo>70.6&&r.running.hi<73.5);
 const rows=priceContracts([
  {ticker:'KXHIGHMIA-26DEC16-T67',strike_type:'less',cap_strike:67,floor_strike:null,yes_bid:'0',yes_ask:'0.01',no_bid:'0.99',no_ask:'1'},
  {ticker:'KXHIGHMIA-26DEC16-B69.5',strike_type:'between',floor_strike:69,cap_strike:70,yes_bid:'0.2',yes_ask:'0.25',no_bid:'0.75',no_ask:'0.8'},
  {ticker:'KXHIGHMIA-26DEC16-B71.5',strike_type:'between',floor_strike:71,cap_strike:72,yes_bid:'0.5',yes_ask:'0.55',no_bid:'0.45',no_ask:'0.5'}],r.dist);
 const t67=rows.find(x=>x.ticker.endsWith('T67'));assert.equal(t67.model_yes,0);assert.equal(t67.edge.no,null);
 const b71=rows.find(x=>x.ticker.endsWith('B71.5'));assert.ok(b71.model_yes>0.55&&b71.model_yes<0.9,String(b71.model_yes));
 const b69=rows.find(x=>x.ticker.endsWith('B69.5'));assert.ok(b69.model_yes<0.2);assert.equal(b69.pick,'NO');
 console.log(rows.map(x=>x.ticker+' '+(x.model_yes*100).toFixed(1)+'%'),r.dist);
});
test('minuteTemp latest reading is used when newer than NWS',()=>{const now=Date.parse('2026-12-17T01:20:00Z');const r=highDistribution({ticker:'KXHIGHMIA-26DEC16-T67',now,nwsObservations:{features:[]},nwsHourly:{properties:{periods:[{startTime:'2026-12-17T01:00:00Z',temperature:70,temperatureUnit:'F'}]}},minuteTemp:{observation:{time:'2026-12-17T01:16:00Z',temperature_f:71.6,min_f:70.7,max_f:72.5,day:'2026-12-16'}}});assert.equal(r.current.source,'minuteTemp');assert.equal(r.minutetemp,true);assert.ok(r.running.lo>=70.7)});
test('missing forecast or observations returns no estimate instead of certainty',()=>{const obs={features:[{properties:{timestamp:'2026-12-16T13:00:00Z',temperature:{value:15.6,unitCode:'wmoUnit:degC',qualityControl:'V'}}}]};assert.equal(highDistribution({ticker:'KXHIGHMIA-26DEC16-T67',now:Date.parse('2026-12-16T13:30:00Z'),nwsObservations:obs}),null);assert.equal(highDistribution({ticker:'KXHIGHMIA-26DEC16-T67',now:Date.parse('2026-12-17T06:00:00Z')}),null)});
test('a report supersedes earlier coarse readings (Chicago case)',()=>{const now=Date.parse('2026-12-17T01:50:00Z');const obs={features:[{properties:{timestamp:'2026-12-16T20:00:00Z',temperature:{value:0,unitCode:'wmoUnit:degC',qualityControl:'V'}}},{properties:{timestamp:'2026-12-17T01:00:00Z',temperature:{value:-2.2,unitCode:'wmoUnit:degC',qualityControl:'V'}}}]};const r=highDistribution({ticker:'KXHIGHCHI-26DEC16-B31.5',now,nwsObservations:obs,nwsHourly:{properties:{periods:[{startTime:'2026-12-17T02:00:00Z',temperature:28,temperatureUnit:'F'}]}},minuteTemp:{observation:{day:'2026-12-16',high_f:32},reports:[{type:'cli',date:'2026-12-16',issued:'2026-12-16T21:30:00Z',max_f:32,min_f:20}]}});assert.ok(r.running.hi<32.5,String(r.running.hi));assert.ok(yesProbability({strike_type:'between',floor_strike:31,cap_strike:32},r.dist)>0.97)});
test('no edge flagged against a nearly settled market that disagrees',()=>{const rows=priceContracts([{ticker:'X-26DEC16-B69.5',strike_type:'between',floor_strike:69,cap_strike:70,yes_bid:'0.99',yes_ask:'1',no_bid:'0',no_ask:'0.01'}],{obsLo:67.1,obsHi:69.8,mu:54,sigma:2});assert.equal(rows[0].conflict,true);assert.equal(rows[0].pick,null)});
