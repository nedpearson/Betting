import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';

const bundled = await build({entryPoints:['src/commission.ts'],bundle:true,format:'esm',platform:'node',write:false});
const {summarizeMonths,previewSettlement} = await import('data:text/javascript;base64,'+Buffer.from(bundled.outputFiles[0].text).toString('base64'));
const s=(date,netCents,commissionCents=0)=>({settledAt:date+'T12:00:00Z',netCents,commissionCents});

test('loss wipes out the provisional monthly amount and a temporary peak does not reduce future profit',()=>{
  const initial=s('2026-01-01',10000,1500);
  const reverse=previewSettlement([initial],s('2026-01-22',-10000),1500);
  assert.equal(reverse.estimateCents,0);
  assert.equal(reverse.adjustmentCents,-1500);
  const feb=previewSettlement([s('2026-01-22',-10000,-1500),initial],s('2026-02-01',2000),1500);
  assert.equal(feb.openingPeakCents,0);
  assert.equal(feb.estimateCents,300);
});
test('month ends use UTC, carry prior losses across gaps, and preserve prior rates',()=>{
  const data=[s('2025-11-07',10000,1500),s('2025-12-07',-7000),{settledAt:'2025-12-31T20:00:00-05:00',netCents:6000,commissionCents:0}];
  const summary=summarizeMonths([...data].reverse());
  assert.deepEqual(summary.map(x=>[x.month,x.lossCarryCents,x.commissionCents]),[['2025-11',0,1500],['2025-12',7000,0],['2026-01',1000,0]]);
  const result=previewSettlement(data,s('2026-04-01',3000),2000);
  assert.equal(result.eligibleCents,2000);
  assert.equal(result.estimateCents,400);
});
test('round once per month even across split one-cent statements',()=>{
  const result=previewSettlement([s('2025-04-01',1)],s('2025-04-01',1),2500);
  assert.equal(result.estimateCents,1);
  assert.throws(()=>previewSettlement([s('2025-04-01',1)],s('2025-03-01',1),0),/chronological/);
});
