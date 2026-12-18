import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Journal, slots, start, end, minute, iso } from './scripts/forward-journal.mjs';
import { due, captureSlot, loadJournal, missExpired, resolvePending } from './scripts/forward-test.mjs';

const first = JSON.parse(readFileSync('scripts/sample/forward-first.json', 'utf8'));
const slot = slots[0];
const locked = Date.parse(first.recordedAt);
const close = Date.parse(first.row.close);
const fixture = () => {
  const j = new Journal();
  const p = j.evaluate(slot,first.row);
  j.lock(slot, first.row, p, null, locked);
  return j;
};
const lines = j => j.records.map(r => JSON.stringify(r)).join('\n')+'\n';

test('fixed window covers 720 distinct hours and 120 city days, with no collection outside the study', () => {
  assert.equal(slots.filter(x=>x.domain === 'btc').length,720);
  assert.equal(slots.filter(x=>x.domain === 'weather').length,120);
  assert.equal(new Set(slots.map(s=>s.id)).size,840);
  assert.ok(slots.every(s=>s.at>=start && s.deadline<end));
  const j = new Journal();
  assert.deepEqual(due(j,start-1),[]);
  assert.deepEqual(due(j,start),[slot]);
  assert.deepEqual(due(j,end),[]);
  missExpired(j,end);
  assert.equal(j.report(end).btc.missed,720);
  assert.equal(j.report(end).weather.missed,120);
  assert.throws(()=>j.lock(slot, first.row,j.evaluate(slot,first.row),null,end),/Duplicate/);
});

test('the first publicly committed forecast exactly reproduces with no settlement and cannot be replaced', () => {
  const j = fixture();
  assert.deepEqual(j.records[0].probs,first.p);
  assert.equal(j.records[0].ticker,first.ticker);
  assert.equal(j.report(locked).btc.pending,1);
  assert.equal(j.report(locked).btc.scores,null);
  assert.deepEqual(loadJournal(lines(j),locked).report(locked),j.report(locked));
  assert.throws(()=>j.lock(slot, first.row,j.evaluate(slot,first.row),null,locked),/Duplicate/);
  assert.throws(()=>loadJournal(lines(j).replace('45118.39','45118.38'), locked), /chain/);
  assert.throws(()=>loadJournal(lines(j).trim(), locked), /incomplete/);
  assert.throws(()=>loadJournal(lines(j),locked-1), /record time/);
});

test('reject labels, delayed captures, tampered scores and premature settlements', () => {
  const j = new Journal(), row = structuredClone(first.row);
  const p = j.evaluate(slot,row);
  assert.throws(()=>j.lock(slot,row,p,null,slot.deadline),/Late/);
  assert.throws(()=>j.lock(slot,row,{...p,ticker:'different'},null,locked),/mismatch/);
  row.ranges[0].outcome=1;
  assert.throws(()=>j.evaluate(slot,row),/settlement data/);
  const f=fixture();
  assert.throws(()=>f.resolve(f.records[0],{outcome:0,settledAt:iso(close-1)},close),/settlement/);
  assert.throws(()=>f.resolve(f.records[0],{outcome:0,settledAt:iso(close+1)},close),/settlement/);
});

test('a pending or unavailable feed cannot be scored, replaced or retried as a late capture', async () => {
  const j = new Journal();
  let now = locked, calls = 0;
  const feeds = {
    capture:async()=>{calls++;return first.row;},
    depth:async()=>{now = slot.deadline;return null;},
    settle:async()=>null,
  };
  await captureSlot(j,slot,feeds,{now:()=>now});
  await captureSlot(j,slot,feeds,{now:()=>now});
  assert.equal(calls,1);
  assert.equal(j.records.length,0);
  missExpired(j,now);
  assert.equal(j.report(now).btc.missed,1);
  const f=fixture();
  await resolvePending(f,feeds,{now:()=>close+minute});
  assert.equal(f.report(close+minute).btc.pending,1);
});

test('one contract at the frozen quote, depth support, fees and slippage all remain separate', async () => {
  const j = new Journal();
  const label = {outcome:0,settledAt:iso(close+minute)};
  const feeds = {
    capture:async()=>first.row,
    depth:async()=>({observedAt:iso(locked),yes:{ask:0.05,size:2},no:null}),
    settle:async()=>label,
  };
  await captureSlot(j,slot,feeds,{now:()=>locked});
  await resolvePending(j,feeds,{now:()=>close+minute});
  await resolvePending(j,feeds,{now:()=>close+minute});
  assert.equal(j.records.length,2);
  const report=loadJournalFromRecords(j,close+minute).report(close+minute);
  assert.equal(report.btc.pending,0);
  assert.equal(report.btc.settled,1);
  const scores=report.btc.scores;
  assert.deepEqual(scores.raw.paper,{trades:1,wins:0,net:-0.06,netWithHalfCentSlippage:-0.065,supported:1,observed:1});
  assert.equal(scores.blend.paper.trades,0);
  assert.equal(scores.market.paper,null);
  assert.throws(()=>j.resolve(j.records[0],label,close+minute),/duplicate/);
  assert.throws(()=>new Journal([j.records[1],j.records[0]],close+minute),/chain/);
});

function loadJournalFromRecords(j, now) {
  return new Journal(JSON.parse(JSON.stringify(j.records)), now);
}

test('weather uses the correct city and only previously settled high errors at capture', () => {
  const chicago = slots.find(s=>s.city==='chi');
  const sample = JSON.parse(readFileSync('scripts/sample/model-inputs.json','utf8')).weather
    .find(r=>r.features.city==='chi');
  const row = {
    ticker:'KXHIGHCHI-26DEC18-B57.5',asOf:iso(chicago.at),close:iso(chicago.at+26*60*minute),
    features:{...sample.features,run:'2026-12-17T18:00Z',priorRun:'2026-12-17T12:00Z',
      strike:{strike_type:'between',floor_strike:57,cap_strike:58}},
    yesBid:0.41,yesAsk:0.42,
  };
  const j = new Journal();
  const before = j.evaluate(chicago,row);
  j.history.push({city:'chi',settled:chicago.at,error:8});
  assert.deepEqual(j.evaluate(chicago,row),before);
  assert.throws(()=>j.evaluate(chicago,{...row,high:58}),/Label/);
  assert.throws(()=>j.evaluate(chicago,{...row,features:{...row.features,city:'mia'}}),/station/);
  j.lock(chicago,row,before,null,chicago.at+5000);
  assert.equal(j.report(chicago.at+5000).weather.pending,1);
  assert.ok(Number.isFinite(before.probs.rolling));
});

test('older settlements cannot consume the next capture window', async () => {
  const j = fixture();
  const time = {now:()=>slots[1].at-30_000};
  let requests = 0;
  await resolvePending(j, {settle:async()=>{requests++;return null;}}, time);
  assert.equal(requests,0);
  assert.equal(j.records.length,1);
});
