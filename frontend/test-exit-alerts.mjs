import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { build } from 'esbuild';

const code = await build({entryPoints:['src/components/ExitAlerts.tsx'],bundle:true,write:false,jsx:'automatic',platform:'node',format:'esm'});
const {actionableExit,currentAlerts,confirmedReview,policyReview} = await import('data:text/javascript;base64,'+Buffer.from(code.outputFiles[0].text).toString('base64'));
const now = Date.parse('2026-12-27T04:01:00Z');
const signal = {at:now-1000,closes:now+60000,ticker:'KXHIGHCHI-26DEC27-B12.5',side:'YES',action:'SELL',plan:'FULL',
  contracts:6.12,quantity:6.12,avg:.62,limit:.57};
const alert = {at:new Date(now-20000).toISOString(),kind:'SELL',ticker:signal.ticker,side:signal.side,quantity:8,limit:.61};
test('a fresh alert always takes quantity and limit from a current, executable matching signal',()=>{
  const display = (patch={},update={}) => currentAlerts({signals:[{...signal,...patch}],alerts:[{...alert,...update}]},now);
  assert.deepEqual(display(),[signal]);
  for(const patch of [{at:now-35000},{at:now+1000},{closes:now},{quantity:0},{quantity:5},{quantity:6.123},{quantity:7},
    {limit:0},{limit:null},{avg:null},{limit:.65},{action:'HOLD'},{action:null},{side:'NO'},{ticker:'OTHER'}])
    assert.deepEqual(display(patch),[],JSON.stringify(patch));
  for(const patch of [{at:new Date(now-35001).toISOString()},{at:'bad'},{kind:'REVIEW'},{side:'NO'}])
    assert.deepEqual(display({},patch),[]);
});
test('partial bids are actionable only for the specific New York NO holding',()=>{
  const ny={...signal,ticker:'KXHIGHNY-26DEC26-B46.5',side:'NO',quantity:2.51,action:'HOLD',plan:undefined};
  assert.equal(actionableExit(ny,now),true);
  assert.equal(actionableExit({...ny,ticker:'KXHIGHNY-26DEC27-B46.5'},now),false);
  assert.equal(actionableExit({...ny,side:'YES'},now),false);
  assert.equal(actionableExit({...ny,quantity:0},now),false);
  const evt={...alert,kind:'EXIT',side:'NO',ticker:ny.ticker};
  assert.deepEqual(currentAlerts({signals:[ny],alerts:[evt]},now),[ny]);
});

function worker() {
  const listeners={},sent=[],opened=[];
  const self={location:{origin:'https://betting.bridgebox.ai'},addEventListener:(name,fn)=>listeners[name]=fn,
    registration:{showNotification:async(title,options)=>sent.push({title,options})},
    clients:{matchAll:async()=>[],openWindow:async url=>opened.push(url)}};
  vm.runInNewContext(fs.readFileSync(new URL('./public/sw.js',import.meta.url),'utf8'),{self,URL,Response,Date:{now:()=>now}});
  async function dispatch(name,evt) {let p;listeners[name]({...evt,waitUntil:v=>p=v});await p;}
  return {self,sent,opened,dispatch};
}

test('fresh test pushes display static copy and acknowledge only after notification success to same-origin windows',async()=>{
  const {self,sent,opened,dispatch}=worker();
  const nonce='277cc6ad-48de-49b5-97ed-76d1153017ed';
  const data={type:'my-bets-test',nonce,expires:now+30000,title:'private',body:'private',ticker:signal.ticker};
  const received=[];
  self.clients.matchAll=async ({type})=>{
    assert.equal(type,'window');
    return [
      {url:'https://betting.bridgebox.ai.invalid/',postMessage:()=>assert.fail('origin mismatch')},
      {url:'https://betting.bridgebox.ai/?tab=portfolio',postMessage:msg=>received.push({...msg})},
    ];
  };
  const push=(patch={})=>dispatch('push',{data:{json:()=>({...data,...patch})}});
  for (const patch of [{expires:now},{expires:now+36000},{expires:null},{nonce:null},{nonce:[nonce]},
    {nonce:nonce+'x'},{nonce:nonce.replace('-49','-19')}]) await push(patch);
  assert.deepEqual(sent,[]);
  assert.deepEqual(received,[]);
  const show=self.registration.showNotification;
  self.registration.showNotification=async()=>{throw Error('blocked')};
  await assert.rejects(push(),/blocked/);
  assert.deepEqual(received,[]);
  self.registration.showNotification=show;
  await push();
  assert.equal(sent.length,1);
  assert.equal(sent[0].title,'Test alert');
  assert.equal(sent[0].options.body,'This browser received your test notification.');
  assert.equal(sent[0].options.tag,'my-bets-test');
  assert.deepEqual(received,[{type:'my-bets-test-delivered',nonce}]);
  assert.deepEqual(opened,[]);
});

test('push handlers skip stale snapshots, do not navigate on delivery, and always open My Bets on tap',async()=>{
  const {sent,opened,dispatch}=worker();
  const data={title:'Exit',body:'Review now',id:1,ticker:signal.ticker,expires:now+15000,url:'https://example.org'};
  for(const patch of [{ticker:'invalid'},{expires:now-1},{expires:now+36001},{expires:null},{body:null}])
    await dispatch('push',{data:{json:()=>({...data,...patch})}});
  await dispatch('push',{data:{json:()=>{throw Error()}}});
  assert.deepEqual(sent,[]);
  await dispatch('push',{data:{json:()=>data}});
  assert.equal(sent.length,1);
  assert.equal(sent[0].options.tag,'exit-'+signal.ticker);
  assert.deepEqual(opened,[]);
  await dispatch('notificationclick',{notification:{close(){},data}});
  assert.deepEqual(opened,['https://betting.bridgebox.ai/?tab=portfolio']);
});

test('only an exact, fresh Astra confirmation follows the live full-position comparison',()=>{
  const input={ticker:signal.ticker,side:signal.side,win:.44,netBid:.5};
  const event={...alert,...input,confirmed:'SELL · Higher net bid.'};
  const recent=(patch={},enabled=true)=>confirmedReview({alerts:[{...event,...patch}],enabled},input,now);
  assert.deepEqual(recent(),{action:'SELL',at:now-20000,why:'Higher net bid.'});
  for(const patch of [{at:new Date(now-150000).toISOString()},{at:new Date(now+1).toISOString()},
    {side:'NO'},{win:.441},{netBid:.51},{ticker:'OTHER'},{confirmed:'HOLD · stale'},{confirmed:'Confirmation unavailable.'}])
    assert.equal(recent(patch),null);
  assert.equal(recent({},false),null);
});

test('a dated strategy review survives a price tick but not a stale signal, new size or direction',()=>{
  const s={...signal,side:'NO',plan:'PARTIAL'};
  const a={...alert,side:s.side,plan:s.plan,contracts:s.contracts,kind:'REVIEW',confirmed:'HOLD · Example. · MATCH_NO'};
  const reviewed=(patch={},change={})=>policyReview({enabled:true,signals:[{...s,...patch}],alerts:[{...a,...change}]},
    s.ticker,s.side,s.contracts,'PARTIAL','MATCH_NO',now);
  assert.ok(reviewed({limit:.42}));
  for (const patch of [{at:now-40000},{closes:now},{side:'YES'},{contracts:1},{plan:'FULL'}])
    assert.equal(reviewed(patch),null);
  for (const change of [{at:new Date(now-86400000).toISOString()},{side:'YES'},{contracts:1},{plan:'FULL'},
    {confirmed:'Confirmation unavailable.'},{confirmed:'SELL · Wrong. · VALUE'}]) assert.equal(reviewed({},change),null);
});

test('an old full-sale alert never becomes a fresh trim, and a protected hold is silent',()=>{
  const partial={...signal,plan:'PARTIAL',trim:{quantity:2,limit:.68,avg:.70}};
  const display=(s,kind='TRIM')=>currentAlerts({signals:[s],alerts:[{...alert,kind}]},now);
  assert.deepEqual(display(partial),[partial]);
  assert.deepEqual(display(partial,'SELL'),[]);
  assert.deepEqual(display(signal),[]);
  for (const patch of [{plan:'HOLD'},{plan:undefined},{trim:null},{action:'HOLD'}])
    assert.deepEqual(display({...partial,...patch}),[]);
});
