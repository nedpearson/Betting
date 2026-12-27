import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { build } from 'esbuild';

const code = await build({entryPoints:['src/components/ExitAlerts.tsx'],bundle:true,write:false,jsx:'automatic',platform:'node',format:'esm'});
const {actionableExit,currentAlerts} = await import('data:text/javascript;base64,'+Buffer.from(code.outputFiles[0].text).toString('base64'));
const now = Date.parse('2026-12-27T04:01:00Z');
const signal = {at:now-1000,closes:now+60000,ticker:'KXHIGHCHI-26DEC27-B12.5',side:'YES',action:'SELL',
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
  const ny={...signal,ticker:'KXHIGHNY-26DEC26-B46.5',side:'NO',quantity:2.51,action:'HOLD'};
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
  return {sent,opened,dispatch};
}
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
