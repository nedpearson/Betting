import test from 'node:test';
import assert from 'node:assert/strict';
import { changes, reviewBody, reviewRows } from './api/_watch_rules.ts';

const now = Date.UTC(2026,11,26,20);
const ticker = 'KXHIGHCHI-26DEC26-B44.5';
const s = {ticker,side:'NO',at:now-500,closes:now+500000,contracts:4,quantity:4,limit:.40,
  avg:.41,netBid:.39,win:.40,action:'HOLD'};
const run = (prev,signal,bet = signal ?? s) => changes(prev,{holdings:[bet], signals:signal?[signal]:[]},now);
test('missing and disputed data preserve HOLD without creating alerts, re-entry and side change reset',()=>{
  const first = run({},s);
  const sell = {...s,action:'SELL',win:.33};
  const gap = run(first.previous,null);
  const skip = run(gap.previous,{...s,action:null,win:null});
  const flip = run(skip.previous,sell);
  assert.equal(flip.notices[0].kind,'SELL');
  assert.deepEqual(run(flip.previous,sell).notices,[]);
  assert.deepEqual(run(first.previous,{...sell,side:'YES'}).notices,[]);
  assert.deepEqual(changes(first.previous,{holdings:[],signals:[]},now).previous,{});
  for (const invalid of [{at:now-25000},{closes:now},{limit:null},{quantity:2}])
    assert.deepEqual(run(first.previous,{...sell,...invalid}).notices,[]);
});
test('New York alerts once for partial depth and again for a full exit, including without a forecast',()=>{
  const ny = {...s,ticker:'KXHIGHNY-26DEC26-B46.5',win:null,action:null,netBid:null,quantity:0,limit:null,avg:null};
  const empty = run({},ny);
  assert.deepEqual(empty.notices,[]);
  const bid = {...ny,quantity:.32,limit:.06,avg:.06};
  const partial = run(empty.previous,bid);
  assert.equal(partial.notices[0].kind,'EXIT');
  assert.deepEqual(reviewRows(partial.notices),[]);
  assert.deepEqual(run(partial.previous,bid).notices,[]);
  assert.deepEqual(run({}, {...bid,side:'YES'}).notices,[]);
  assert.equal(run(partial.previous,{...bid,quantity:4}).notices[0].kind,'FULL');
});
test('batch exports exactly four approved fields and never more than 12 contracts',()=>{
  const rows = reviewRows(Array.from({length:14},(_,i)=>({...s,ticker:'KXHIGHCHI-26DEC26-T'+(30+i)})));
  assert.equal(rows.length,12);
  assert.deepEqual(reviewBody(rows).positions[0],{ticker:'KXHIGHCHI-26DEC26-T30',side:'NO',win:.40,netBid:.39});
});

test('first plan and direction changes use one complete group without charging for bid ticks or outages',()=>{
  const a={...s,plan:'PARTIAL'}, b={...s,plan:'HOLD',ticker:'KXHIGHCHI-26DEC26-B46.5'};
  const snapshot = (signals) => ({holdings:[a,b],signals});
  const first=changes({},snapshot([a,b]),now);
  assert.deepEqual(first.notices.map(n=>n.kind),['REVIEW','REVIEW']);
  assert.deepEqual(reviewBody(first.notices).positions.map(Object.keys),[a,b].map(()=>['ticker','side','win','netBid']));
  const outage=changes(first.previous,snapshot([{...a,plan:undefined}]),now);
  assert.deepEqual(outage.notices,[]);
  const stable=changes(outage.previous,snapshot([{...a,limit:.38},b]),now);
  assert.deepEqual(stable.notices,[]);
  const trim=changes(stable.previous,snapshot([{...a,plan:'HOLD'},b]),now);
  assert.equal(trim.notices.length,2);
  const full=changes(trim.previous,snapshot([{...a,action:'SELL',plan:'FULL',win:.3},b]),now);
  assert.deepEqual(full.notices.map(n=>n.kind),['SELL','REVIEW']);
  assert.deepEqual(changes({},snapshot([a]),now).notices,[]);
  assert.deepEqual(changes({},snapshot([a,{...b,win:null}]),now).notices,[]);
});
