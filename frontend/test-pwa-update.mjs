import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
function setup(fail=false){
 const handlers={},deleted=[],calls=[];
 const self={location:{origin:'https://betting.bridgebox.ai'},addEventListener:(name,fn)=>handlers[name]=fn,skipWaiting:async()=>{},clients:{claim:async()=>{}}};
 vm.runInNewContext(fs.readFileSync(new URL('./public/sw.js',import.meta.url),'utf8'),{self,caches:{keys:async()=>['boi-shell-v1','other-app'],delete:async k=>deleted.push(k)},URL,Response,fetch:async(r,o)=>{calls.push(o);if(fail)throw Error('offline');return new Response('new release')}});
 return {handlers,deleted,calls};
}
test('only legacy app caches are removed on activation',async()=>{const s=setup();let p;s.handlers.activate({waitUntil:x=>p=x});await p;assert.deepEqual(s.deleted,['boi-shell-v1'])});
test('navigation and APIs bypass cached responses',async()=>{const s=setup();for(const path of ['/','/api/markets']){let p;s.handlers.fetch({request:{url:'https://betting.bridgebox.ai'+path,method:'GET',mode:'navigate'},respondWith:x=>p=x});assert.equal(await (await p).text(),'new release')}assert.equal(s.calls.every(x=>x.cache==='no-store'),true)});
test('offline never serves a previous authenticated shell or data',async()=>{const s=setup(true);for(const path of ['/','/api/markets']){let p;s.handlers.fetch({request:{url:'https://betting.bridgebox.ai'+path,method:'GET',mode:'navigate'},respondWith:x=>p=x});assert.equal((await p).status,503)}});
test('cross-origin requests and writes pass through',()=>{const s=setup();for(const request of [{url:'https://other.example/',method:'GET',mode:'navigate'},{url:'https://betting.bridgebox.ai/api/orders',method:'POST',mode:'cors'}])s.handlers.fetch({request,respondWith:()=>assert.fail('unexpected interception')});assert.equal(s.calls.length,0)});
