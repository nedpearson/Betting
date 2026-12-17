import test from 'node:test'; import assert from 'node:assert/strict';
import {reasonsFor} from './src/oddsReasoning.ts';
const base={city:{station:'KMIA'},contracts:[]};
test('outage vs future',()=>{
 const out=reasonsFor('A',{...base,climate_day:{start:new Date(Date.now()-3600e3).toISOString()},model:{over:false,hours_left:5,running_high:null,current:null,forecast:{mu:75,sigma:1,models:12}}});
 assert.match(out[0],/No station readings/);
 const fut=reasonsFor('A',{...base,climate_day:{start:new Date(Date.now()+3600e3).toISOString()},model:{over:false,hours_left:24,running_high:null,current:null,forecast:{mu:75,sigma:1,models:12}}});
 assert.match(fut[0],/hasn't started/);
});
