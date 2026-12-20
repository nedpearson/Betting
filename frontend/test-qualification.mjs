import test from 'node:test';
import assert from 'node:assert/strict';
import { qualify } from './src/qualification.ts';
import { positionRisk } from './src/portfolioRisk.ts';

const now = Date.parse('2026-12-20T06:00:00Z');
const stamp = (offset = 0) => new Date(now + offset).toISOString();
const ticker = 'KXHIGHCHI-26DEC20-B45.5';
const registry = [{ version: 'fixture', series: 'KXHIGHCHI', rules: 'r1', study: 'reviewed-id', fees: 'f1',
  until: stamp(60000), maxLoss: 10, maxClusterLoss: 3, maxAgeMs: 60000 }];
const candidate = {
  ticker, action: 'BUY_NO', entry_price: '0.62', estimated_probability: '0.75', max_entry_price: '0.62',
  conservative_probability: '0.70', conservative_edge: '0.055', model: 'fixture', recommended_contracts: '1',
  evidence_summary: 'synthetic only', validation: { status: 'validated', evidence: {
    ticker, side: 'NO', study: 'reviewed-id', rules: 'r1', upper: 0.8, complete: true, conflict: false,
    failure_mode: 'model error', settlement_verified: true, available: stamp(-5000), decision: stamp(), source_as_of: stamp(-10000),
    costs: { verified: true, fee: 0.02, slippage: 0.005, schedule: 'f1' },
    book: { ticker, status: 'active', close: stamp(50000), observed: stamp(-200), yes_bid: .38, no_bid: .60, yes_size: 1, no_size: 5 },
    risk: { as_of: stamp(-300), complete: true, pending_included: true, fixed_size: true, limit_breached: false, gross: 5, cluster: 1 },
  } },
};
test('production registry is empty even with all asserted fields, synthetic NO uses YES bid and lower bound', () => {
  assert.equal(qualify(candidate, now), null);
  const result = qualify(candidate, now, registry);
  assert.equal(result.ask, .62);
  assert.equal(result.size, 1);
  assert.equal(result.conservativeNet.toFixed(4), '0.0550');
  assert.equal(result.net.toFixed(4), '0.1050');
  const yes = structuredClone(candidate);
  Object.assign(yes, { action: 'BUY_YES', entry_price: '0.40', conservative_edge: '0.275' });
  yes.validation.evidence.side = 'YES';
  assert.equal(qualify(yes, now, registry).size, 5);
});
test('missing, stale, mismatched or unsafe evidence always withholds a recommendation', () => {
  for (const [path, value] of [
    ['ticker','OTHER'], ['action','BUY_YES'], ['model','new'], ['conservative_edge','0.07'],
    ['conservative_probability','0.645'], ['recommended_contracts','2'], ['entry_price','0.61'],
    ['e.study','other'], ['e.rules','v2'], ['e.upper',.70], ['e.conflict',true], ['e.failure_mode',''],
    ['e.available',stamp(1)], ['e.source_as_of',stamp(-60000)], ['e.book.close',stamp()], ['e.book.observed',stamp(-15000)],
    ['e.book.ticker','OTHER'], ['e.book.yes_size',.99], ['e.book.no_bid',.63], ['e.book.status','closed'],
    ['e.costs.fee',null], ['e.costs.slippage',undefined], ['e.costs.verified',false], ['e.costs.schedule','other'],
    ['e.risk.pending_included',false], ['e.risk.cluster',2.6], ['e.risk.gross',9.7], ['e.risk.fixed_size',false],
    ['e.risk.limit_breached',true], ['e.risk.as_of',stamp(-60001)], ['e.settlement_verified',false],
  ]) {
    const c = structuredClone(candidate), keys = path.replace(/^e\./,'validation.evidence.').split('.');
    const field = keys.pop();
    keys.reduce((a, k) => a[k], c)[field] = value;
    assert.equal(qualify(c, now, registry), null, path);
  }
});
const account = { status: 'verified_live', positions_complete: true, verified_at: stamp(), open_positions_count: 3,
  total_cost_basis: '17.0050', positions: [ticker, 'KXHIGHCHI-26DEC20-B47.5','KXHIGHCHI-26DEC21-B45.5'].map((t,i) =>
    ({ ticker: t, side: i===2 ? 'YES' : 'no', cost_basis_excludes_fees: true, contracts: i===1?'8.50':'10.00', cost_basis: ['7','6.005','4'][i] })) };
test('same city-day NO positions can lose only one bracket, unrelated events get no hedge credit', () => {
  const result = positionRisk(account, now);
  assert.equal(result.gross,17.005);
  assert.equal(result.clusters.length,2);
  assert.equal(result.clusters[0].lossBound,4.505);
  assert.equal(result.clusters[1].lossBound,4);
});
test('never fill unknown risk with zero or display partial, duplicated or expired totals', () => {
  for (const patch of [{ positions_complete: false }, { open_positions_count: 2 }, { verified_at: stamp(-90000) },
    { total_cost_basis: '17' }, { verified_at: stamp(1) }, { status: 'failed' }]) {
    assert.equal(positionRisk({...account,...patch}, now),null);
  }
  for (const patch of [{ticker}, {side:'unknown'}, {cost_basis:null}, {contracts:'1'}, {cost_basis_excludes_fees:false}]) {
    const copy=structuredClone(account);
    Object.assign(copy.positions[1],patch);
    assert.equal(positionRisk(copy,now),null);
  }
});
