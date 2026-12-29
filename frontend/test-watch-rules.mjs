import test from 'node:test';
import assert from 'node:assert/strict';
import { changes, reviewBody, reviewRows } from './api/_watch_rules.ts';
import { exitAlertQuote } from './src/exitAlertQuote.ts';

const now = Date.UTC(2026,11,26,20);
const ticker = 'KXHIGHCHI-26DEC26-B44.5';
const s = {ticker,side:'NO',at:now-500,closes:now+500000,contracts:4,quantity:4,limit:.40,
  avg:.41,netBid:.39,win:.40,action:'HOLD',modelValidated:true,exitFee:.08};
const run = (prev,signal,bet = signal ?? s) => changes(prev,{holdings:[bet], signals:signal?[signal]:[]},now);
test('missing and disputed data preserve HOLD without creating alerts, re-entry and side change reset',()=>{
  const first = run({},s);
  const sell = {...s,action:'SELL',win:.33,plan:'FULL'};
  const gap = run(first.previous,null);
  const skip = run(gap.previous,{...s,action:null,win:null});
  const incomplete = run(skip.previous,{...sell,plan:undefined});
  assert.deepEqual(incomplete.notices,[]);
  assert.equal(incomplete.previous[ticker].action,'HOLD');
  const flip = run(incomplete.previous,sell);
  assert.equal(flip.notices[0].kind,'SELL');
  assert.deepEqual(run(flip.previous,sell).notices,[]);
  assert.deepEqual(run(first.previous,{...sell,side:'YES'}).notices.map(n=>n.kind),['REVIEW']);
  assert.deepEqual(changes(first.previous,{holdings:[],signals:[]},now).previous,{});
  for (const invalid of [{at:now-25000},{closes:now},{limit:null},{quantity:2}])
    assert.deepEqual(run(first.previous,{...sell,...invalid}).notices,[]);
});
test('New York alerts once for partial depth and again for a full exit, including without a forecast',()=>{
  const ny = {...s,ticker:'KXHIGHNY-26DEC26-B46.5',modelValidated:false,win:null,action:null,netBid:null,quantity:0,limit:null,avg:null};
  const empty = run({},ny);
  assert.deepEqual(empty.notices,[]);
  const bid = {...ny,quantity:.32,limit:.06,avg:.06,exitFee:.0013};
  const partial = run(empty.previous,bid);
  assert.equal(partial.notices[0].kind,'EXIT');
  assert.deepEqual(reviewRows(partial.notices),[]);
  assert.deepEqual(run(partial.previous,bid).notices,[]);
  assert.deepEqual(run({}, {...bid,side:'YES'}).notices,[]);
  assert.equal(run(partial.previous,{...bid,quantity:4}).notices[0].kind,'FULL');
});
test('missing or invalid validation never authorizes a signal or a paid batch, even from a saved event',()=>{
  const held=run({},s).previous;
  for (const modelValidated of [false,undefined,'true',null]) {
    const bad={...s,action:'SELL',win:.33,plan:'FULL',modelValidated};
    const result=run(held,bad);
    assert.deepEqual(result.notices,[]);
    assert.equal(result.signals[0].action,null);
    assert.equal(result.signals[0].plan,undefined);
    assert.deepEqual(reviewRows([{...bad,kind:'SELL',reviewGroupSize:1}]),[]);
  }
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

test('a closed sibling triggers a new strategy once, even if its survivor stays HOLD during an outage',()=>{
  const a={...s,plan:'HOLD'}, b={...a,ticker:'KXHIGHCHI-26DEC26-B46.5'};
  // Simulate the previous deployment's saved state with no group metadata.
  const old=Object.fromEntries([a,b].map(h=>[h.ticker,{action:'HOLD',side:'NO',depth:2,plan:'HOLD'}]));
  const gap=changes(old,{holdings:[a,b],signals:[]},now);
  assert.deepEqual(gap.notices,[]);
  assert.deepEqual(changes(gap.previous,{holdings:[a,b],signals:[a,b]},now).notices,[]);
  for (const state of [old,run(old,null,a).previous]) {
    const single=run(state,a);
    assert.deepEqual(single.notices.map(n=>[n.kind,n.ticker,n.reviewGroupSize]),[['REVIEW',ticker,1]]);
    assert.deepEqual(run(single.previous,a).notices,[]);
    const paired=changes(single.previous,{holdings:[a,b],signals:[a,b]},now);
    assert.deepEqual(reviewRows(paired.notices).map(n=>n.ticker),[a.ticker,b.ticker]);
  }
});

test('a protected HOLD never sends SELL and a partial exit uses only a verified TRIM',()=>{
  const held=run({},{...s,plan:'HOLD'});
  const sell={...s,action:'SELL',win:.33,plan:'HOLD'};
  const protectedHold=run(held.previous,sell);
  assert.deepEqual(protectedHold.notices,[]);
  const partial={...sell,plan:'PARTIAL'};
  const trim={quantity:1.25,limit:.42,avg:.43,exitFee:.0215};
  for (const bad of [undefined,{...trim,quantity:4},{...trim,limit:.2},{...trim,avg:.3}]) {
    const blocked=run(protectedHold.previous,{...partial,trim:bad});
    assert.ok(blocked.notices.every(n=>n.kind==='REVIEW'));
    assert.equal(blocked.previous[ticker].action,'HOLD');
  }
  const first=run(protectedHold.previous,{...partial,trim});
  assert.deepEqual(first.notices.map(n=>[n.kind,n.trim]),[['TRIM',trim]]);
  assert.deepEqual(exitAlertQuote(first.notices[0],now),{kind:'TRIM',...trim});
  assert.deepEqual(run(first.previous,{...partial,trim}).notices,[]);
  assert.deepEqual(reviewBody(reviewRows(first.notices)),{positions:[{ticker,side:s.side,win:.33,netBid:s.netBid}]});
});

test('a capped batch keeps complete events and all alerts even if a trim and its siblings cannot fit',()=>{
  const singles=['NY','AUS','LAX','MIA','DEN'].flatMap(city=>['26','27'].map(day=>({
    ...s,ticker:'KXHIGH'+city+'-26DEC'+day+'-B44.5',plan:'FULL',action:'SELL',win:.33,
  })));
  const group=[
    {...s,plan:'PARTIAL',action:'SELL',win:.33,trim:{quantity:1.25,limit:.42,avg:.43,exitFee:.0215}},
    ...['46','48'].map(strike=>({...s,ticker:'KXHIGHCHI-26DEC26-B'+strike+'.5',plan:'HOLD',contracts:2.75,quantity:2.75})),
  ];
  const initial=Object.fromEntries([...singles,...group].map(h=>[h.ticker,{action:'HOLD',side:'NO',depth:2,plan:'HOLD'}]));
  const scan=(signals,prev=initial)=>changes(prev,{holdings:signals,signals},now);
  const all=[...singles,...group];
  const first=scan(all);
  assert.equal(first.notices.filter(n=>n.kind==='SELL').length,10);
  assert.equal(first.notices.filter(n=>n.kind==='TRIM').length,1);
  assert.deepEqual(reviewRows(first.notices).map(n=>n.ticker),singles.map(s=>s.ticker));
  assert.deepEqual(scan(all,first.previous).notices,[]);
  const second=scan([...group,...singles]);
  const rows=reviewRows(second.notices);
  assert.equal(rows.length,12);
  assert.deepEqual(rows.slice(0,3).map(n=>n.ticker),group.map(s=>s.ticker));
  assert.ok(reviewBody(rows).positions.every(p=>Object.keys(p).length===4));
  // A missing or malformed sibling after save must invalidate its whole event.
  for (const saved of [second.notices.filter(n=>n.ticker!==group[1].ticker),
    second.notices.map(n=>n.ticker===group[1].ticker?{...n,win:null}:n)]) {
    assert.deepEqual(reviewRows(saved).map(n=>n.ticker),singles.map(s=>s.ticker));
  }
});
