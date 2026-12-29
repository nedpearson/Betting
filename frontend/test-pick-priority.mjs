import {test} from 'node:test';
import assert from 'node:assert/strict';
import {isQuarterMarket,prioritizePicks} from './src/pickPriority.ts';
const row = (ticker, edge, duration=60) => ({
  value:edge==null ? null : {net:edge+.03,conservativeNet:edge},
  m:{ticker,open_time:'2026-12-26T20:00Z',close_time:new Date(Date.parse('2026-12-26T20:00Z')+duration*60000).toISOString()}
});

test('identify 15-minute series or duration, never a longer market nearing its close',()=>{
  assert.equal(isQuarterMarket({ticker:'KXETH15M-EVENT-X'}),true);
  assert.equal(isQuarterMarket(row('CUSTOM',.15,15).m),true);
  assert.equal(isQuarterMarket(row('KXHIGHCHI-26DEC26-T47',.13,1440).m),false);
  assert.equal(isQuarterMarket({ticker:'OTHER',close_time:'2026-12-26T20:15Z'}),false);
});

test('weather comparisons never outrank vetted picks and retain default order',()=>{
  const rows=[row('generic',.2),row('watch',null),row('later',.19),row('mia',null),row('chi',null)];
  const original=structuredClone(rows);
  const sorted=prioritizePicks(rows);
  assert.deepEqual(sorted.map(r=>r.m.ticker),['generic','later','watch','mia','chi']);
  assert.deepEqual(rows,original);
  assert.equal(sorted[2].value,null);
  assert.equal(prioritizePicks([row('hour',.07),row('brief',.069,15)])[0].m.ticker,'hour');
});
