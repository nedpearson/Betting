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

function worker(){
  const listeners={},shown=[],opened=[];
  const self={
    addEventListener:(type,fn)=>listeners[type]=fn,
    registration:{
      getNotifications:async({tag})=>shown.filter(n=>n.tag===tag),
      showNotification:async(title,options)=>shown.push({title,...options}),
    },
    clients:{matchAll:async()=>[],openWindow:async url=>opened.push(url)},
  };
  runInNewContext(readFileSync(new URL('./public/sw.js',import.meta.url),'utf8'),{self,Date});
  async function dispatch(type,params) {
    let pending;
    listeners[type]({...params,waitUntil:value=>pending=value});
    await pending;
  }
  return {self,shown,opened,push:data=>dispatch('push',{data:{json:()=>data}}),
    tap:data=>dispatch('notificationclick',{notification:{data,close(){}}})};
}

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
