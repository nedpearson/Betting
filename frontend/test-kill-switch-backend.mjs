import test from 'node:test';import assert from 'node:assert/strict';import {register} from 'node:module';
// Vercel resolves './x.js' to './x.ts'; mirror that for Node's test runner.
register('data:text/javascript,'+encodeURIComponent(`export async function resolve(s,c,n){try{return await n(s,c)}catch(e){if(s.startsWith('.')&&s.endsWith('.js'))return n(s.slice(0,-3)+'.ts',c);throw e}}`));
Object.assign(process.env,{BOI_AUTH_URL:'https://auth.example.test',BOI_AUTH_PUBLISHABLE_KEY:'publishable-fixture',BOI_OWNER_USER_ID:'owner-id'});
const ownerAuth=address=>address==='https://auth.example.test/auth/v1/user'?new Response(JSON.stringify({id:'owner-id',email:'o@example.test',email_confirmed_at:'2026-12-01T00:00:00Z'}),{status:200}):null;
process.env.BOI_BACKEND_URL='http://backend.test';process.env.BOI_ADMIN_TOKEN='server-secret';
const seen=[];let backendHalted=false;
globalThis.fetch=async(url,init={})=>{const a=ownerAuth(String(url));if(a)return a;seen.push({url:String(url),method:init.method||'GET',auth:init.headers?.Authorization});
  const ok=init.method!=='POST'||init.headers?.Authorization==='Bearer server-secret';
  if(ok&&init.method==='POST')backendHalted=String(url).endsWith('/api/kill_switch');
  // Mirror backend/boi/api.py: POST /api/kill_switch returns only {status,time}.
  const isHaltPost=init.method==='POST'&&String(url).endsWith('/api/kill_switch');
  return new Response(JSON.stringify(ok?(isHaltPost?{status:'HALTED',time:'t'}:{status:backendHalted?'HALTED':'ACTIVE',is_halted:backendHalted}):{detail:'Invalid admin token'}),{status:ok?200:401,headers:{'content-type':'application/json'}})};
const {default:handler}=await import('./api/kill_switch.ts');
const call=async(method,query={},body={})=>{let out={};const res={setHeader(){},status(c){out.code=c;return this},json(d){out.data=d;return this}};await handler({method,query,body,headers:{host:'betting.bridgebox.ai',origin:'https://betting.bridgebox.ai',cookie:'boi_access=session-fixture'}},res);return out};
test('halt and resume reach the backend with the server-side admin token',async()=>{
  const halt=await call('POST');assert.equal(halt.code,200);assert.equal(seen.at(-1).auth,'Bearer server-secret');assert.equal(backendHalted,true);assert.equal(halt.data.is_halted,true,'status-only HALTED must read as halted');
  const resume=await call('POST',{action:'resume'});assert.equal(resume.code,200);assert.ok(seen.at(-1).url.endsWith('/api/resume'));assert.equal(backendHalted,false);
});
test('a rejected token reports the backend real state and explains why',async()=>{
  process.env.BOI_ADMIN_TOKEN='wrong';
  const r=await call('POST');assert.equal(r.code,502);assert.match(r.data.error,/BOI_ADMIN_TOKEN/);assert.equal(r.data.is_halted,false);
  process.env.BOI_ADMIN_TOKEN='server-secret';
});
