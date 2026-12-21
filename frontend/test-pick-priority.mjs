import {test} from 'node:test';
import assert from 'node:assert/strict';
import {prioritizePicks} from './src/pickPriority.ts';
const now = Date.parse('2026-12-21T02:00:00Z');
const row = (name, edge, duration = 60, remaining = 6) => ({
  name, value: edge == null ? null : {net:edge + .03, conservativeNet:edge},
  m: {open_time:new Date(now+(remaining-duration)*60000).toISOString(),
      close_time:new Date(now+remaining*60000).toISOString()}
});
const order = (...rows) => prioritizePicks(rows,now).map(r=>r.name);

test('prefer all qualifying 15-minute contracts within one cent of the best remaining conservative edge', () => {
  const h=row('long',.07), a=row('BTC',.060,15), b=row('ETH',.069,15), c=row('XRP',.059,15);
  const original=structuredClone(a);
  assert.deepEqual(order(h,c,a,b,row('major',.15)),['major','ETH','BTC','long','XRP']);
  assert.deepEqual(a,original);
});
test('no preference for a near-close hourly contract, sub-3 cent edge, final 30s, future, missing clock or a watch row', () => {
  const leader=row('long',.036), near=row('near',.035,60,10), weak=row('weak',.0299,15),
    late=row('late',.033,15,.5), future=row('future',.032,15,16), missing=row('unknown',.031,15),
    watch=row('watch',null,15), favorite=row('favorite',null,15);
  delete missing.m.open_time;
  assert.deepEqual(order(watch,weak,late,leader,near,future,missing,favorite),
    ['long','near','late','future','unknown','weak','watch','favorite']);
  assert.deepEqual(order(leader,row('boundary',.03,15)), ['boundary','long']);
});
