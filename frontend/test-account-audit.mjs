import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectAccount,accountFailure,accountProviderCode} from './api/_account_audit.ts';
const now=Date.parse('2026-12-14T05:00:00Z');
test('checks complete read-only position and fill records',async()=>{
 const r=await inspectAccount(async path=>path.includes('positions')?{market_positions:[{ticker:'FIXTURE',position_fp:'-2',market_exposure_dollars:'1.5',exchange_index:0}],cursor:''}:{fills:[{fill_id:'fixture',created_time:new Date(now-1000).toISOString(),count_fp:'2'}],cursor:''},now);
 assert.deepEqual(r.map(x=>x.ok),[true,true]);assert.ok(r.every(x=>x.summary.includes('not certified')));
});
test('missing payloads, future timestamps and duplicate cursors fail closed',async()=>{
 const r=await inspectAccount(async path=>path.includes('positions')?{market_positions:[],cursor:'same'}:{fills:[{fill_id:'f',created_time:new Date(now+10000).toISOString(),count_fp:'2'}],cursor:''},now);
 assert.deepEqual(r.map(x=>x.ok),[false,false]);
});
test('no fabricated zero data on transport failure',async()=>{
 const r=await inspectAccount(async()=>{throw Error('offline')},now);
 assert.deepEqual(r.map(x=>x.ok),[false,false]);
});

test('account errors identify authorization without exposing credentials',async()=>{const r=await inspectAccount(async()=>{throw Error('Account read unavailable (HTTP 401)')},now);assert.ok(r.every(x=>!x.ok&&x.summary.includes('authorization rejected (HTTP 401)')));assert.ok(!accountFailure(Error('secret-text')).includes('secret-text'))});
test('allowlisted Kalshi authentication details distinguish key mismatch from clock failure',()=>{
 assert.match(accountFailure(Error(accountProviderCode(401,{code:'authentication_error',details:'INCORRECT_API_KEY_SIGNATURE'}))),/signature mismatch/);
 assert.match(accountFailure(Error(accountProviderCode(401,{code:'header_timestamp_expired'}))),/clock/);
 assert.match(accountFailure(Error(accountProviderCode(401,{code:'authentication_error',details:'NOT_FOUND'}))),/key ID not found/);
 assert.equal(accountProviderCode(401,{code:'authentication_error',details:'private-looking-value'}),'Account read unavailable (HTTP 401)');
});
