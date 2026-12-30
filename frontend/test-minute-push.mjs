import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import webPush from 'web-push';
import {sendMinuteAlert} from './api/_minute_push.ts';

const keys=webPush.generateVAPIDKeys();
const device={
  endpoint:'https://web.push.apple.com/test-notification',
  keys:{p256dh:webPush.generateVAPIDKeys().publicKey,auth:randomBytes(16).toString('base64url')},
};
const now=Date.parse('2026-12-30T01:10:00Z');
const iso=t=>new Date(t).toISOString();
const incident={id:3,city:'chi',kind:'missing',at:iso(now),lastGood:iso(now-240000)};

function transport(t){
  const calls=[];
  t.mock.method(Date,'now',()=>now);
  t.mock.method(webPush,'sendNotification',async (sub,raw,opts)=>{
    const request=webPush.generateRequestDetails(sub,raw,opts);
    calls.push({sub,payload:JSON.parse(raw),opts,request});
    if(sub.endpoint.endsWith('bad')) throw Error('unavailable');
  });
  return calls;
}

test('MinuteTemp sends one private high-priority push per distinct subscription and isolates transport errors',async t=>{
  const calls=transport(t);
  const devices=[device,{...device,ignored:'hidden'},{...device,endpoint:device.endpoint+'-bad'},
    {...device,endpoint:'https://example.invalid/'}];
  const counts=await sendMinuteAlert({...incident,body:'hidden',url:'hidden'},devices,keys);
  assert.deepEqual(counts,{delivered:1,failed:2});
  assert.equal(calls.length,2);
  const {sub,payload,opts,request}=calls[0];
  assert.deepEqual(sub,device);
  assert.deepEqual(payload,{type:'minute-feed',id:3,city:'chi',kind:'missing',at:now,lastGood:now-240000,expires:now+300000});
  assert.equal(opts.urgency,'high');
  assert.equal(opts.TTL,300);
  assert.equal(request.headers.Topic,'minute-chi');
  assert.equal(request.headers['Content-Encoding'],'aes128gcm');
  assert.equal(request.body.includes('minute-feed'),false);
});

test('MinuteTemp refuses invalid events and keys, and a retry inherits the original expiry',async t=>{
  const calls=transport(t);
  for(const patch of [{id:0},{id:'1'},{city:'__proto__'},{city:['chi']},{kind:'EXIT'},
    {at:'invalid'},{at:iso(now+3000)},{at:iso(now-300000),lastGood:null},{lastGood:iso(now+1)}])
    assert.equal((await sendMinuteAlert({...incident,...patch},[device],keys)).delivered,0);
  assert.equal((await sendMinuteAlert(incident,[device],{})).delivered,0);
  assert.equal(calls.length,0);
  await sendMinuteAlert({...incident,at:iso(now-90000)},[device],keys);
  assert.equal(calls[0].opts.TTL,210);
});

function worker(caches){
  const listeners={},shown=[],opened=[];
  const self={
    caches,
    addEventListener:(type,fn)=>listeners[type]=fn,
    registration:{
      getNotifications:async({tag})=>shown.filter(n=>n.tag===tag),
      showNotification:async(title,options)=>shown.push({title,...options}),
    },
    clients:{matchAll:async()=>[],openWindow:async url=>opened.push(url)},
  };
  runInNewContext(readFileSync(new URL('./public/sw.js',import.meta.url),'utf8'),{self,Date,Response});
  async function dispatch(type,params) {
    let pending;
    listeners[type]({...params,waitUntil:value=>pending=value});
    await pending;
  }
  return {self,shown,opened,push:data=>dispatch('push',{data:{json:()=>data}}),
    tap:data=>dispatch('notificationclick',{notification:{data,close(){}}})};
}

test('dismissing a recovery and restarting the worker cannot replay an older outage',async t=>{
  let clock=now;
  t.mock.method(Date,'now',()=>clock);
  const entries=new Map();
  const caches={open:async()=>({
    match:async key=>entries.get(key)?.clone(),
    put:async(key,value)=>entries.set(key,value),
  })};
  const outage={type:'minute-feed',city:'chi',kind:'missing',id:3,at:now-60000,expires:now+240000,lastGood:null};
  const recovery={...outage,kind:'recovered',id:4,at:now,expires:now+300000};
  const first=worker(caches);
  await first.push(outage);
  await first.push(recovery);
  assert.equal(first.shown.length,2);
  first.shown.length=0;
  const next=worker(caches);
  await next.push(outage);
  await next.push(recovery);
  assert.equal(next.shown.length,0);
  for (const city of ['nyc','mia','lax','all']) await next.push({...outage,city});
  await next.push({...outage,city:'invalid'});
  assert.equal(next.shown.length,4);
  assert.equal(entries.size,5);
  for (const [key,response] of entries) {
    const {id,expires}=key.endsWith('/chi') ? recovery : outage;
    assert.deepEqual(await response.clone().json(),{id,expires});
  }
  clock=now+300000;
  const afterExpiry=worker(caches);
  await afterExpiry.push({...outage,at:clock,expires:clock+300000});
  assert.equal(afterExpiry.shown.length,1);
});

test('concurrent retries are serialized even with storage blocked and a failed first display',async t=>{
  t.mock.method(Date,'now',()=>now);
  for (const caches of [undefined,{open:async()=>{throw Error('blocked');}},
    {open:async()=>({match:async()=>undefined,put:async()=>{throw Error('full');}})}]) {
    const {self,shown,push}=worker(caches);
    delete self.registration.getNotifications;
    const show=self.registration.showNotification;
    self.registration.showNotification=async()=>{throw Error('failed display');};
    const event={type:'minute-feed',city:'chi',kind:'recovered',id:4,at:now,expires:now+300000,lastGood:null};
    await assert.rejects(push(event),/failed display/);
    self.registration.showNotification=show;
    await Promise.all([push(event),push(event),push({...event,id:3,kind:'missing'})]);
    assert.deepEqual(shown.map(n=>n.data.id),[4]);
    await push({...event,id:5,kind:'stale'});
    assert.deepEqual(shown.map(n=>n.data.id),[4,5]);
  }
});

test('a one-device test is explicitly labeled and isolated from real outage and exit notifications',async t=>{
  const calls=transport(t);
  const event={...incident,kind:'test',city:'all',lastGood:null};
  for(const [patch,targets] of [[{city:'chi'},[device]],[{at:iso(now-30000)},[device]],[{},[device,device]]])
    assert.equal((await sendMinuteAlert({...event,...patch},targets,keys)).delivered,0);
  assert.equal(calls.length,0);
  assert.deepEqual(await sendMinuteAlert(event,[device],keys),{delivered:1,failed:0});
  assert.equal(calls.length,1);
  const {payload,opts}=calls[0];
  assert.equal(payload.type,'my-bets-test');
  assert.equal(payload.expires,now+30000);
  assert.equal(opts.topic,'minute-test');
  const {shown,push}=worker();
  await push(payload);
  assert.equal(shown.length,1);
  assert.equal(shown[0].tag,'minute-test');
  assert.match(shown[0].title,/MinuteTemp · Test alert/);
  assert.match(shown[0].body,/test of your weather alerts/);
});

test('service worker shows CT outage and recovery separately from My Bets, without duplicate or out-of-order alerts',async t=>{
  const calls=transport(t);
  const {shown,push,tap,opened}=worker();
  for(const event of [incident,{...incident,kind:'recovered',id:4},{...incident,kind:'collector',city:'all',id:5,lastGood:null}])
    await sendMinuteAlert(event,[device],keys);
  const [outage,recovery,collector]=calls.map(c=>c.payload);
  await push({...outage,title:'SELL',body:'hidden',url:'https://example.org/'});
  await push(outage);
  await push(recovery);
  await push(outage);
  await push(collector);
  assert.equal(shown.length,3);
  assert.equal(shown[0].title,'MinuteTemp · Chicago');
  assert.match(shown[0].body,/Reading unavailable at 7:10 PM CT.*7:06 PM CT/);
  assert.doesNotMatch(shown[0].body,/SELL|hidden|bids|My Bets/);
  assert.match(shown[1].body,/Service restored/);
  assert.match(shown[2].body,/Checks delayed/);
  assert.deepEqual(shown.map(n=>n.tag),['minute-chi','minute-chi','minute-all']);
  assert.deepEqual(opened,[]);
  await tap({...shown[0].data,url:'https://example.org/'});
  await tap({});
  assert.deepEqual(opened,['https://betting.bridgebox.ai/','https://betting.bridgebox.ai/?tab=portfolio']);
});

test('service worker rejects malformed or stale feed alerts even with a valid-looking exit ticker',async t=>{
  const calls=transport(t);
  const {self,shown,push}=worker();
  await sendMinuteAlert({...incident,city:'lax',kind:'stale'},[device],keys);
  const data=calls[0].payload;
  for(const patch of [{city:'bad'},{kind:'SELL'},{city:['chi']},{id:0},{expires:now},{expires:now+300001},
    {at:now+2500},{lastGood:now+1},{at:now-310000,expires:now+1000}])
    await push({...data,ticker:'KXHIGHCHI-26DEC29-T55',title:'Exit',body:'hidden',...patch});
  assert.deepEqual(shown,[]);
  delete self.registration.getNotifications;
  await push(data);
  assert.equal(shown[0].title,'MinuteTemp · Los Angeles');
  assert.match(shown[0].body,/Reading overdue/);
});
