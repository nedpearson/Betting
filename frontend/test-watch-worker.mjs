import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { randomBytes } from 'node:crypto';

const host = 'betting.bridgebox.ai';
const key = randomBytes(32).toString('hex');
const body = { token: randomBytes(32).toString('hex') };
const ticker = 'KXHIGHCHI-27JAN01-B30.5';
const compiled = await build({
  entryPoints:['api/watch.ts'], platform:'node',format:'esm',write:false,bundle:true,
  plugins:[{name:'offline',setup(b){
    b.onResolve({filter:/(_watch_(feed|push)|_minute_push)\.js$/}, ({path}) => ({path,namespace:'fixtures'}));
    b.onLoad({filter:/.*/,namespace:'fixtures'}, () => ({contents:
      'export const sendMinuteAlert = (...args) => globalThis.minutePush(...args), sendTestAlert = () => false, liveSignals = () => globalThis.feed(), notify = () => globalThis.push(), createKeys = () => ({});'}));
  }}]
});
const { default:worker } = await import('data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].text).toString('base64'));
const run = async (patch={}) => {
  let status;
  await worker({headers:{host},method:'POST',body,...patch},{setHeader(){},status(code){status=code;return this;},
    json(value){assert.deepEqual(Object.keys(value),['ok']);}});
  return status;
};

test('require a fresh production challenge, publish before one authorized confirmation and respect exhausted slots',async t=>{
  const original = {...process.env};
  const previousFetch = global.fetch;
  t.after(()=>{process.env=original; global.fetch=previousFetch; delete global.feed; delete global.push;});
  Object.assign(process.env,{BOI_AUTH_URL:'https://test-project.supabase.co',BOI_AUTH_PUBLISHABLE_KEY:'fixture',
    BOI_MEMBER_GATE:randomBytes(32).toString('hex'),BOI_AI_REVIEW_ENABLED:'true',OPENAI_API_KEY:key,VERCEL_ENV:'preview'});
  const calls=[],inputs=[],confirmed=[];
  let active=true,charge=true,firstPlan=false,modelValidated=true;
  global.feed=async()=>{
    calls.push('feed');
    const row={ticker,side:'NO',win:.21,netBid:.44,action:'SELL',at:Date.now(),closes:Date.now()+45000,
      plan:'FULL',quantity:9,contracts:9,limit:.41,avg:.45,hold:2,sell:3,exitFee:.15,modelValidated};
    if (firstPlan) {
      Object.assign(row,{action:'HOLD',win:.70,plan:'PARTIAL'});
      const sibling={...row,ticker:'KXHIGHCHI-27JAN01-B32.5',contracts:3,quantity:3,plan:'HOLD'};
      return {holdings:[row,sibling],signals:[row,sibling]};
    }
    return {holdings:[row],signals:[row]};
  };
  global.push=async()=>{calls.push('push');};
  global.fetch=async(url,init)=>{
    const data=JSON.parse(init.body);
    if (url==='https://api.openai.com/v1/responses'){
      calls.push('astra');inputs.push(JSON.parse(data.input));
      const text=JSON.stringify({reviews:[{index:0,action:'SELL',rule:'VALUE',why:'The net bid exceeds the expected settlement value.'}]});
      const response=firstPlan ? JSON.stringify({reviews:[0,1].map(index=>({index,rule:'MATCH_NO',action:'HOLD',
        why:'The expected settlement value exceeds the net bid.'}))}) : text;
      return Response.json({status:'completed',output:[{content:[{text:response,type:'output_text'}]}]});
    }
    assert.ok(url.endsWith('/rpc/boi_weather_exit'));
    calls.push(data.op);
    if(data.op==='begin'){
      if(!active || data.args.token!==body.token) return Response.json({error:'denied'});
      active=false;
      return Response.json({runId:'run',previous:{[ticker]:{action:'HOLD',side:'NO',depth:2}}});
    }
    if(data.op==='save')return Response.json({events:data.args.notices.map(e=>({...e,id:3})),charge:charge && data.args.canReview});
    if(data.op==='confirm'){confirmed.push(data.args);return Response.json({ok:true});}
    throw Error('Unexpected operation');
  };
  assert.equal(await run(),403);
  process.env.VERCEL_ENV='production';
  assert.equal(await run({method:'GET'}),405);
  assert.equal(await run({headers:{host:'unknown'}}),403);
  assert.equal(await run({body:{}}),403);
  assert.deepEqual(calls,[]);
  assert.equal(await run(),200);
  assert.deepEqual(calls,['begin','feed','save','push','astra','confirm']);
  assert.equal(confirmed[0].id,3);
  assert.match(confirmed[0].confirmation,/^SELL/);
  assert.deepEqual(inputs,[{positions:[{ticker,side:'NO',win:.21,netBid:.44}]}]);
  calls.length=0;
  assert.equal(await run(),403);
  assert.deepEqual(calls,['begin']);
  active=true;charge=false;calls.length=0;
  assert.equal(await run(),200);
  assert.deepEqual(calls,['begin','feed','save','push']);
  // An initial plan is a single review, never a spurious SELL push or a second bill.
  firstPlan=true; active=true; charge=true; calls.length=0;
  assert.equal(await run(),200);
  assert.deepEqual(calls,['begin','feed','save','astra','confirm','confirm']);
  assert.equal(inputs.length,2);
  assert.deepEqual(inputs[1].positions.map(Object.keys),[0,1].map(()=>['ticker','side','win','netBid']));
  assert.match(confirmed[1].confirmation,/^HOLD .*MATCH_NO$/);
  calls.length=0; active=true; charge=false;
  assert.equal(await run(),200);
  assert.deepEqual(calls,['begin','feed','save']);
  // Even with a review budget available, a paper signal is never pushed or billed.
  for (firstPlan of [false,true]) {
    calls.length=0; active=true; charge=true; modelValidated=false;
    assert.equal(await run(),200);
    assert.deepEqual(calls,['begin','feed','save']);
  }
});

test('a single-use feed nonce only delivers the stored feed notice and never runs portfolio logic',async t=>{
  const old={...process.env};
  t.after(()=>{process.env=old;delete global.minutePush;});
  Object.assign(process.env,{BOI_AUTH_URL:'https://fixture.supabase.co',BOI_AUTH_PUBLISHABLE_KEY:'test',
    BOI_MEMBER_GATE:randomBytes(32).toString('hex'),VERCEL_ENV:'production'});
  const feedToken=randomBytes(32).toString('hex'), sent=[], calls=[];
  const event={id:1,city:'nyc',kind:'missing',at:new Date().toISOString(),lastGood:null};
  let used=false;
  global.minutePush=(...payload)=>{sent.push(payload);return {delivered:1,failed:0};};
  t.mock.method(global,'fetch',async (url,init)=>{
    assert.equal(url,'https://fixture.supabase.co/rest/v1/rpc/boi_minute_feed_notice');
    const {op,args}=JSON.parse(init.body); calls.push(op);
    if(op==='begin' && !used && args.token===feedToken){
      used=true;return Response.json({claim:'server',event,devices:[{}],keys:{}});
    }
    if(op==='complete'){
      assert.deepEqual(args,{claim:'server',delivered:1,failed:0});return Response.json({ok:true});
    }
    return Response.json({error:'denied'});
  });
  assert.equal(await run({body:{feedToken,token:key}}),403);
  assert.equal(await run({body:{feedToken,city:'chi'}}),403);
  assert.equal(await run({body:{feedToken},headers:{host:'example.invalid'}}),403);
  assert.equal(await run({body:{feedToken}}),200);
  assert.equal(await run({body:{feedToken}}),403);
  assert.deepEqual(sent,[[event,[{}],{}]]);
  assert.deepEqual(calls,['begin','complete','begin']);
});
