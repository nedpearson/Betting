import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

// Keep the real watchOwner, paperStore and endpoint validation. Stub both transports.
const compiled = await build({
  stdin:{resolveDir:process.cwd(),contents:"export {watchOwner} from './api/_watch_store.ts'; export {mock} from './api/_access.js';"},
  platform:'node',format:'esm',write:false,bundle:true,define:{'process.env.BOI_MEMBER_GATE':'"fixture"'},
  plugins:[{name:'offline',setup(b){
    b.onResolve({filter:/_(access|watch_push)\.js$/},()=>({path:'mock',namespace:'fixture'}));
    b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:
      'export const mock={}, provider=(...a)=>mock.provider(...a), sendTestAlert=(...a)=>mock.send(...a);'}));
  }}],
});
const {watchOwner,mock}=await import('data:text/javascript;base64,'+Buffer.from(compiled.outputFiles[0].text).toString('base64'));
const endpoint='https://fcm.googleapis.com/fcm/send/device', nonce='277cc6ad-48de-49b5-97ed-76d1153017ed';
const device={endpoint,keys:{auth:'device-secret'}}, keys={privateKey:'server-secret'};
const rpc='/rest/v1/rpc/boi_paper_watch';
function setup(t) {
  const fetch=t.mock.method(globalThis,'fetch',()=>assert.fail('unexpected network request'));
  t.after(()=>assert.equal(fetch.mock.callCount(),0));
  const f={calls:[],sent:[],data:{device,keys},accepted:true};
  mock.provider=async(...args)=>{f.calls.push(args);return {ok:true,data:f.data};};
  mock.send=async(...args)=>{f.sent.push(args);return f.accepted;};
  return f;
}
async function invoke(watch,body,method='POST') {
  let status;
  return watchOwner({query:{watch},method,body},{status(n){status=n;return this;},json(data){return {status,data};}});
}

test('private worker operations, unsupported methods and invalid paper or push inputs never reach storage',async t=>{
  const f=setup(t);
  for (const op of ['tick','settle','test','unknown','paper','status'])
    assert.equal((await invoke(op,{enabled:true,endpoint,nonce,subscription:device})).status,400);
  for (const op of ['tick','settle','test','paper-state','test-alert'])
    assert.equal((await invoke(op,{enabled:true,endpoint,nonce},'GET')).status,405);
  for (const enabled of [undefined,null,0,1,'false','true',[],{}])
    assert.equal((await invoke('paper-state',{enabled})).status,400);
  for (const patch of [{endpoint:null},{endpoint:'https://invalid.example/'},{nonce:null},{nonce:[nonce]},
    {nonce:nonce+'x'},{nonce:nonce.replace('-49','-19')},{nonce:nonce.replace('-97','-c7')}])
    assert.deepEqual(await invoke('test-alert',{endpoint,nonce,...patch}),{status:400,data:{ok:false}});
  assert.deepEqual([f.calls,f.sent],[[],[]]);
});

test('paper state changes forward only an explicit boolean and GET only reads the journal',async t=>{
  const f=setup(t);
  for (const enabled of [true,false]) {
    f.data={enabled};
    assert.deepEqual(await invoke('paper-state',{enabled,op:'tick',rows:[{}]}),{status:200,data:{enabled}});
    assert.deepEqual(f.calls.shift(),[rpc,{p_gate:'fixture',op:'paper-state',args:{enabled}}]);
  }
  assert.deepEqual(await invoke('paper',undefined,'GET'),{status:200,data:{enabled:false}});
  assert.deepEqual(f.calls,[[rpc,{p_gate:'fixture',op:'paper',args:{}}]]);
  assert.deepEqual(f.sent,[]);
});

test('a test alert uses only the matching stored device and keys, never returning private data',async t=>{
  const f=setup(t);
  const send=()=>invoke('test-alert',{endpoint,nonce,device:{endpoint:'other'},keys:{privateKey:'untrusted'}});
  for (const bad of [null,{...device,endpoint:endpoint+'-other'}]) {
    f.data={device:bad,keys};
    assert.deepEqual(await send(),{status:503,data:{ok:false}});
  }
  assert.deepEqual(f.sent,[]);
  f.data={device,keys};
  assert.deepEqual(await send(),{status:200,data:{ok:true}});
  f.accepted=false;
  assert.deepEqual(await send(),{status:503,data:{ok:false}});
  assert.deepEqual(f.sent,[[device,keys,nonce],[device,keys,nonce]]);
  assert.deepEqual(f.calls,Array(4).fill([rpc,{p_gate:'fixture',op:'test',args:{endpoint}}]));
  f.data={error:keys.privateKey,device,keys};
  assert.deepEqual(await send(),{status:503,data:{error:'Exit monitoring unavailable'}});
  assert.equal(f.sent.length,2);
});
