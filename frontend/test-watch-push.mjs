import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import webPush from 'web-push';
import { createKeys, notify, sendTestAlert, subscription, validEndpoint } from './api/_watch_push.ts';

const keys = createKeys();
const endpoint = 'https://fcm.googleapis.com/fcm/send/abc123:APA91b-example';
const device = { endpoint, keys: { auth:randomBytes(16).toString('base64url'), p256dh:createKeys().publicKey } };
const now = Date.parse('2026-12-27T04:01:02.250Z');
const signal = { id:5, ticker:'KXHIGHCHI-26DEC27-B45.5', side:'YES', quantity:5.21, contracts:5.21,
  kind:'SELL', plan:'FULL', action:'SELL', at:now-2000, closes:now+90000, limit:.3925, avg:.46,
  hold:22, sell:24, reason:'private', win:.4, netBid:.45,modelValidated:true,exitFee:.09 };

test('accept browser push services only and retain just the subscription keys', () => {
  for (const url of [endpoint,'https://fcm.googleapis.com/wp/test',
    'https://updates.push.services.mozilla.com/wpush/v2/gAAAAA==-_',
    'https://web.push.apple.com/XYZ_-1', 'https://wns2-db5p.notify.windows.com/w/?token=abc%2B']) {
    assert.equal(validEndpoint(url),true);
  }
  for (const url of [null,{},'https://localhost','https://127.0.0.1/wpush/v2/test',
    'http://fcm.googleapis.com/fcm/send/abc', 'https://fcm.googleapis.com:8080/fcm/send/abc',
    'https://fcm.googleapis.com@localhost/fcm/send/abc', 'https://localhost@fcm.googleapis.com/fcm/send/abc',
    'https://fcm.googleapis.com.invalid/fcm/send/abc','https://web.push.apple.com/../evil',
    'https://fcm.googleapis.com/fcm/send/../../path',endpoint+'?redirect=x',endpoint+'#bad',endpoint+'\n']) {
    assert.equal(validEndpoint(url),false);
    assert.equal(subscription({...device,endpoint:url}),null);
  }
  assert.deepEqual(subscription({...device,expirationTime:null,keys:{...device.keys,extra:'ignore'}}),device);
  const fakePoint = Buffer.alloc(65); fakePoint[0]=4;
  for (const bad of [null,{}, {auth:'bad'}, {p256dh:fakePoint.toString('base64url')}, {p256dh:device.keys.p256dh+'='}]) {
    assert.equal(subscription({endpoint,keys:bad && Object.keys(bad).length ? {...device.keys,...bad} : bad}),null);
  }
});

// Never invoke the network transport. Build one encrypted request locally to
// exercise web-push's actual parsing of the generated VAPID and device keys.
function harness(t) {
  const sent=[], removed=[];
  t.mock.method(Date,'now',()=>now);
  t.mock.method(webPush,'sendNotification',async (sub,payload,opts)=>{
    sent.push({sub,payload:JSON.parse(payload),opts});
    const statusCode = Number(sub.endpoint.split('-').at(-1));
    if (statusCode) throw {statusCode};
  });
  const send=(patch={},devices=[device])=>notify({...signal,...patch},devices,keys,async url=>removed.push(url));
  return {sent,removed,send};
}

test('test alerts validate one device, send only a receipt token and expiry, and fail closed',async t=>{
  const {sent}=harness(t);
  const nonce='277cc6ad-48de-49b5-97ed-76d1153017ed';
  for (const bad of [null,{endpoint},[device],{...device,endpoint:'https://example.org'}])
    assert.equal(await sendTestAlert(bad,keys,nonce),false);
  for (const bad of ['',nonce+'x',nonce.replace('-49','-19'),[nonce],null])
    assert.equal(await sendTestAlert(device,keys,bad),false);
  for (const bad of [null,{}, {...keys,privateKey:'bad'}, {...keys,publicKey:'bad'}])
    assert.equal(await sendTestAlert(device,bad,nonce),false);
  assert.equal(sent.length,0);
  assert.equal(await sendTestAlert({...device,extra:signal},keys,nonce),true);
  assert.equal(sent.length,1);
  const {sub,payload,opts}=sent[0];
  assert.deepEqual(sub,device);
  assert.deepEqual(payload,{type:'my-bets-test',nonce,expires:now+30000});
  assert.equal(opts.TTL,30);
  assert.equal(opts.timeout,4000);
  assert.equal(opts.urgency,'high');
  const request=webPush.generateRequestDetails(sub,JSON.stringify(payload),opts);
  assert.equal(request.headers['Content-Encoding'],'aes128gcm');
  assert.equal(request.body.includes(nonce),false);
  assert.equal(await sendTestAlert({...device,endpoint:endpoint+'-410'},keys,nonce),false);
  assert.equal(sent.length,2);
});

test('fresh SELL sends only the time, size, side and marginal limit with a short TTL', async t=>{
  const {sent,send}=harness(t);
  await send();
  assert.equal(sent.length,1);
  const {sub,payload,opts}=sent[0];
  assert.deepEqual(Object.keys(payload).sort(),['body','expires','id','ticker','title']);
  assert.match(payload.title,/HOLD → SELL/);
  assert.match(payload.body,/10:01:00 PM CT.*5\.21 YES.*39\.25¢/);
  assert.equal(payload.expires,signal.at+25000);
  assert.equal(opts.TTL,23);
  assert.equal(opts.urgency,'high');
  const request=webPush.generateRequestDetails(sub,JSON.stringify(payload),opts);
  assert.equal(request.headers['Content-Encoding'],'aes128gcm');
  assert.equal(request.body.includes('KXHIGHCHI'),false);
});

test('NY partial and full liquidity are separate from an actual SELL and expire by close', async t=>{
  const {sent,send}=harness(t);
  const ny={ticker:'KXHIGHNY-26DEC26-B46.5',side:'NO',action:null,plan:undefined,modelValidated:false,kind:'EXIT',quantity:1.5,closes:now+2700};
  await send(ny);
  await send({...ny,kind:'FULL',quantity:signal.contracts});
  await send({...ny,kind:'FULL'});
  await send({...ny,side:'YES'});
  assert.equal(sent.length,2);
  assert.match(sent[0].payload.body,/1\.5 NO/);
  assert.match(sent[0].payload.title,/Partial exit/);
  assert.match(sent[1].payload.title,/Full exit/);
  assert.equal(sent[0].payload.expires,ny.closes);
  assert.equal(sent[0].opts.TTL,2);
});

test('skip invalid, stale, unfillable or untrusted alerts and deduplicate endpoints', async t=>{
  const {sent,send}=harness(t);
  for (const patch of [{at:now-25000},{at:now-27000},{at:now+1000},{at:null},{closes:now},{quantity:0},{quantity:4},
    {modelValidated:undefined},{modelValidated:false},{exitFee:null},{exitFee:-1},{exitFee:10},
    {limit:null},{limit:.6},{avg:null},{limit:.00111},{side:'unknown'},{action:'HOLD'},{kind:'EXIT'},{ticker:'x'}])
    await send(patch);
  assert.equal(sent.length,0);
  await send({},[device,device,{...device,endpoint:'https://example.org'},{endpoint}]);
  assert.equal(sent.length,1);
});

test('purge only 404 and 410 and isolate transient delivery failures', async t=>{
  const {sent,removed,send}=harness(t);
  await send({},[404,410,429,503,0].map(code=>({...device,endpoint:endpoint+'-'+code})));
  assert.equal(sent.length,5);
  assert.deepEqual(removed.sort(),[endpoint+'-404',endpoint+'-410']);
});

test('push only publishes the protected size and repriced limit on a partial plan',async t=>{
  const {sent,send}=harness(t);
  const trim={quantity:1.11,limit:.50,avg:.52,exitFee:.0194};
  const partial={plan:'PARTIAL',kind:'TRIM',trim};
  for (const patch of [{plan:'HOLD'},{plan:undefined},{plan:'PARTIAL',trim},{...partial,trim:undefined},
    {...partial,modelValidated:false},{...partial,trim:{...trim,exitFee:null}},
    {...partial,trim:{...trim,quantity:signal.contracts}},{...partial,trim:{...trim,limit:.3}},
    {...partial,trim:{...trim,avg:.40}},{...partial,trim:{...trim,quantity:1.111}}]) await send(patch);
  assert.equal(sent.length,0);
  await send(partial);
  assert.equal(sent.length,1);
  assert.match(sent[0].payload.title,/Partial exit plan/);
  assert.match(sent[0].payload.body,/1.11 YES.*50¢/);
  assert.doesNotMatch(sent[0].payload.body,/5\.21|39\.25/);
});
