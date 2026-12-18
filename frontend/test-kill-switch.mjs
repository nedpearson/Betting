import test from 'node:test';import assert from 'node:assert/strict';
import {register} from 'node:module';
// Vercel resolves './x.js' to './x.ts'; mirror that for Node's test runner.
register('data:text/javascript,'+encodeURIComponent(`export async function resolve(s,c,n){try{return await n(s,c)}catch(e){if(s.startsWith('.')&&s.endsWith('.js'))return n(s.slice(0,-3)+'.ts',c);throw e}}`));
delete process.env.BOI_BACKEND_URL;delete process.env.VITE_BACKEND_URL;process.env.VERCEL='1';
const {default:handler}=await import('./api/_owner_kill_switch.ts');
const call=async(method,query={},body={})=>{let out={};const res={setHeader(){},status(c){out.code=c;return this},json(d){out.data=d;return this}};await handler({method,query,body},res);return out};
test('without an order service, halt state is not faked in memory',async()=>{
  delete process.env.BOI_TRADING_HALTED;
  const before=await call('GET');assert.equal(before.data.is_halted,false);assert.equal(before.data.execution_available,false);
  const post=await call('POST');assert.equal(post.code,409);assert.equal(post.data.is_halted,false);
  const after=await call('GET');assert.equal(after.data.is_halted,false,'POST must not flip per-instance memory');
});
test('deployment setting halts durably and cannot be cleared from the app',async()=>{
  process.env.BOI_TRADING_HALTED='true';
  assert.equal((await call('GET')).data.is_halted,true);
  const resume=await call('POST',{action:'resume'});assert.equal(resume.code,409);assert.equal(resume.data.is_halted,true);
  delete process.env.BOI_TRADING_HALTED;
});
