import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {MODEL,PROMPT_VERSION,analyze,astraReview,researchInput,validResearch} from './api/_astra.mjs';
import {replay,publicSnapshot,validateRows,paper} from './scripts/astra-backtest.mjs';

const rows = JSON.parse(readFileSync(new URL('./scripts/sample/settled.json',import.meta.url)));
const input = publicSnapshot(rows[0]);
const mock = {summary:'No observations yet.',challenge:'Compare station readings.',checks:['Check updates.'],
  reason:'missing_core_input',flag:'gap',sources:[1],limitations:'One snapshot.'};
const reply = {model:MODEL,prompt:PROMPT_VERSION,review:mock,probability_weight:0,verified:false};

test('limit requests to public fields and indexed citations',()=>{
  for (const bad of [{account:{}},{outcome:1},{evidence:['   ']},{evidence:['a'.repeat(1501)]},
    {evidence:Array(10).fill('s'.repeat(1000))},{evidence:['Bearer example']},{baseline:NaN},
    {baseline:-1},{yesAsk:0.8,yesBid:0.9}]) assert.equal(researchInput({...input,...bad}),null);
  assert.deepEqual(researchInput(input).evidence[0],{index:1,text:input.evidence[0]});
  for (const bad of [{flag:'buy'},{sources:[1,1]},{sources:[0]},{sources:[4]},{checks:[]},{odds:0.9}])
    assert.ok(!validResearch({...mock,...bad},3));
});

test('structured review has no tools, no storage, no key in body and fails closed',async t=>{
  const fetch = t.mock.method(globalThis,'fetch',async (url,opts)=>{
    assert.equal(url,'https://api.openai.com/v1/responses');
    const payload=JSON.parse(opts.body);
    assert.equal(payload.model,MODEL);
    assert.equal(payload.tools,undefined);
    assert.equal(payload.store,false);
    assert.equal(payload.text.format.strict,true);
    assert.ok(!opts.body.includes('test-only-secret'));
    return Response.json({status:'completed',output:[{content:[{type:'output_text',text:JSON.stringify({...mock,flag:undefined})}]}]});
  });
  assert.deepEqual(await analyze(input,'test-only-secret'),reply);
  fetch.mock.mockImplementation(async()=>Response.json({error:{code:'model_not_found',message:'test-only-secret'}},{status:404}));
  const failed=await analyze(input,'test-only-secret');
  assert.equal(failed.code,'model_not_found');
  assert.equal(failed.review,undefined);
  assert.ok(!JSON.stringify(failed).includes('test-only-secret'));
  assert.equal(fetch.mock.callCount(),2);
});

test('only enabled same-site POST can request a review',async t=>{
  const fetch=t.mock.method(globalThis,'fetch',()=>{throw Error()});
  const host='betting.bridgebox.ai', headers={host,origin:'https://'+host};
  const env={BOI_AI_REVIEW_ENABLED:'true',OPENAI_API_KEY:'unit-test'};
  const req={headers,method:'POST',body:input};
  const res={setHeader(){},status(s){this.s=s;return this},json(){return this.s}};
  await astraReview(req,res,{}); assert.equal(res.s,503);
  await astraReview({...req,method:'GET'},res,env); assert.equal(res.s,405);
  await astraReview({...req,headers:{host,origin:'https://other.com'}},res,env); assert.equal(res.s,403);
  assert.equal(await astraReview({...req,body:rows[0]},res,env),400);
  assert.equal(fetch.mock.callCount(),0);
});

test('historical replay is time ordered, rejects duplicate or unclosed rows and withholds outcomes',async()=>{
  assert.throws(()=>validateRows([rows[0],rows[0]]));
  assert.throws(()=>validateRows([{...rows[0],asOf:rows[0].close}]));
  assert.throws(()=>validateRows([{...rows[0],settledAt:rows[0].asOf}]));
  const calls=[];
  const result=await replay([rows[1],rows[0]],async snapshot=>{calls.push(snapshot);return reply});
  assert.deepEqual(calls[0],input);
  assert.deepEqual(Object.keys(input).sort(),['baseline','domain','evidence','yesAsk','yesBid']);
  const c=result.scores.all.comparison;
  assert.deepEqual(c.astraHalfMarketWhenFlagged,c.alwaysHalfMarket);
  assert.equal(c.astraSkipFlaggedPaper.trades,0);
  assert.ok(c.currentPaper.trades>0);
  const clear=await replay([rows[0]],async()=>({...reply,review:{...mock,reason:'usable',flag:'clear'}}));
  assert.deepEqual(clear.scores.all.comparison.astraHalfMarketWhenFlagged,clear.scores.all.current);
  assert.deepEqual(clear.scores.all.comparison.astraSkipFlaggedPaper,clear.scores.all.currentPaper);
});

test('missing reviews never stand in for model evidence, partial comparisons are paired',async()=>{
  const blocked=await replay(rows,async()=>({code:'unconfigured'}));
  assert.equal(blocked.scores.all.comparison,null);
  assert.equal(blocked.status,'unavailable');
  let calls=0;
  const incomplete=await replay(rows,async()=>++calls===1?reply:{code:'rate_limited'});
  assert.equal(incomplete.status,'partial');
  assert.equal(calls,2);
  assert.equal(incomplete.scores.all.comparison.current.n,1);
  assert.equal(incomplete.scores.all.current.n,60);
});

test('reproduce the saved public baseline including YES/NO cost and per-order fees',async()=>{
  const {scores,status}=await replay(rows);
  assert.equal(status,'baseline_only');
  assert.equal(scores.all.current.brier,0.298434);
  assert.equal(scores.weather.current.n,24);
  assert.equal(scores.btc.current.n,36);
  assert.equal(scores.all.currentPaper.net,-16.82);
  assert.equal(paper([{side:'no',quantity:1,yesBid:0.6,outcome:0}]).net,0.58);
  assert.equal(paper([{side:'yes',quantity:2,yesAsk:0.5,outcome:0}]).net,-1.04);
});

test('v2 maps evidence reasons consistently and rejects stale prompt versions',async t=>{
  const reasons = {usable:'clear',measured_instability:'sensitive',missing_core_input:'gap',incompatible_evidence:'conflict'};
  let reason;
  t.mock.method(globalThis,'fetch',async(_url,opts)=>{
    const body=JSON.parse(opts.body);
    assert.ok(body.instructions.includes('method-wide risks'));
    assert.deepEqual(new Set(body.text.format.schema.properties.reason.enum),new Set(Object.keys(reasons)));
    return Response.json({status:'completed',output:[{content:[{type:'output_text',
      text:JSON.stringify({...mock,reason,flag:undefined})}]}]});
  });
  for (reason of Object.keys(reasons)){
    const response=await analyze(input,'test-only-secret');
    assert.equal(response.prompt,'research-v2');
    assert.equal(response.review.flag,reasons[reason]);
    assert.equal(response.probability_weight,0);
    assert.equal(validResearch({...response.review,flag:'bad'},3),false);
  }
  reason='invented';
  assert.equal((await analyze(input,'test-only-secret')).code,'invalid_output');
  const old=await replay(rows.slice(0,1),async()=>({...reply,prompt:'research-v1'}));
  assert.equal(old.status,'unavailable');
  assert.equal(old.scores.all.reviewed,0);
});

test('a measured sensitivity is tracked separately from missing evidence',async()=>{
  const sample=rows.slice(0,4);
  const reasons=['usable','measured_instability','missing_core_input','incompatible_evidence'];
  const flags=['clear','sensitive','gap','conflict'];
  let i=0;
  const run=await replay(sample,async()=>({...reply,review:{...mock,reason:reasons[i],flag:flags[i++]}}));
  const c=run.scores.all.comparison;
  assert.deepEqual(c.flags,{clear:1,sensitive:1,gap:1,conflict:1});
  assert.deepEqual(c.astraSkipFlaggedPaper,paper([run.records[0]]));
  assert.equal(run.records.filter(r=>r.review.reason==='missing_core_input').length,1);
});

test('all 94 v2 snapshots use distinct events and exclude identifiers and settlement fields',()=>{
  const held=JSON.parse(readFileSync(new URL('./scripts/sample/holdout.json',import.meta.url)));
  const combined=validateRows([...rows,...held]);
  assert.equal(combined.length,94);
  assert.equal(held.filter(r=>r.domain==='btc').length,14);
  for(const r of combined){
    const snap=publicSnapshot(r);
    assert.ok(snap.evidence.length>=8);
    const body=JSON.stringify(snap);
    for(const field of [r.ticker,r.asOf,r.settledAt,r.close,...r.sources])assert.ok(!body.includes(field));
    assert.doesNotMatch(body,/26DEC|2026-|actual (result|high)|result was|settled (yes|no)|final payout/i);
  }
});
