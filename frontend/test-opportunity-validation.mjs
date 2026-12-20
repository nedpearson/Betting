import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// Mirror the existing API tests' Vercel .js -> .ts resolution. Authentication
// has its own suite; this file isolates the recommendation response boundary.
register('data:text/javascript,' + encodeURIComponent(`
export async function resolve(s,c,n) {
  if (s === './_access.js' && /\\/api\\/(best_trade|opportunities)\\.ts$/.test(c.parentURL || ''))
    return {url:'data:text/javascript,export const ownerRoute = handler => handler;',shortCircuit:true};
  try { return await n(s,c); } catch (e) {
    if (s.startsWith('.') && s.endsWith('.js')) return n(s.slice(0,-3)+'.ts',c);
    throw e;
  }
}`));
process.env.BOI_BACKEND_URL = 'https://backend.example.test';
process.env.VERCEL = '1';

const { default: bestTrade } = await import('./api/best_trade.ts');
const { default: opportunities } = await import('./api/opportunities.ts');
const { researchOpportunity, researchOpportunities } = await import('./api/_opportunity_validation.ts');

const candidate = Object.freeze({
  ticker: 'KXBTC-99DEC2020-B45350', action: 'BUY_NO', category: 'CANDIDATE', model: 'fixture_btc',
  estimated_probability: '0.7584', conservative_probability: '0.7184', conservative_edge: '0.1834',
  entry_price: '0.5100', max_entry_price: '0.5100', evidence_summary: 'Synthetic research only',
});
const weather = { ...candidate, ticker: 'KXHIGHCHI-99DEC20-B45.5', validation: { status: 'validated' } };
const now = Date.now();
const book = {
  ticker: 'KXBTC-99DEC2020-B45250', status: 'active', close_time: new Date(now + 300_000).toISOString(),
  strike_type: 'between', floor_strike: 45200, cap_strike: 45299.99,
  yes_bid_dollars: '0.19', yes_ask_dollars: '0.20', no_ask_dollars: '0.81',
};
const noBook = { ...book, ticker: candidate.ticker, floor_strike: 45300, cap_strike: 45399.99,
  yes_bid_dollars: '0.49', yes_ask_dollars: '0.50', no_ask_dollars: '0.51' };

function feeds(t, backend, markets = []) {
  const calls = [];
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async input => {
    const url = String(input);
    calls.push(url);
    if (url.startsWith('https://backend.example.test/')) return Response.json(backend || {}, { status: backend ? 200 : 503 });
    if (url.startsWith('https://api.exchange.coinbase.com/')) return Response.json({ price: '45250.00', time: new Date(now).toISOString() });
    if (url.startsWith('https://api.elections.kalshi.com/')) return Response.json({ markets });
    assert.fail('Unexpected network destination in synthetic API test: ' + url);
  });
  return calls;
}

async function invoke(handler) {
  const result = { headers: {} };
  const res = {
    setHeader(key, value) { result.headers[key] = value; },
    status(code) { result.code = code; return res; },
    json(data) { result.data = data; return res; },
  };
  await handler({ method: 'GET', query: {} }, res);
  assert.equal(result.code, 200);
  assert.match(result.headers['Cache-Control'], /no-store/);
  return result.data;
}

test('normalization preserves raw estimates, rejects weather/malformed rows and defaults all unknown validation to research-only', () => {
  for (const validation of [undefined, {}, true, { status: 'unknown' }, { status: 'VALIDATED' }, { status: 'research_only' }]) {
    const result = researchOpportunity({ ...candidate, validation });
    assert.equal(result.validation.status, 'research_only');
    assert.equal(result.estimated_probability, candidate.estimated_probability);
    assert.equal(result.conservative_edge, candidate.conservative_edge);
    assert.ok(result.validation.reason);
  }
  const validated = { ...candidate, validation: { status: 'validated', evidence: 'fixture only' } };
  assert.equal(researchOpportunity(validated).validation.status, 'research_only');
  assert.equal(researchOpportunity(validated, true).validation.status, 'research_only', 'current local models cannot assert validation');
  assert.equal(validated.validation.status, 'validated', 'normalization must not mutate its input');
  for (const bad of [null, 'candidate', [], {}, { ...candidate, ticker: '' }, { ...candidate, action: 'NO_TRADE' },
    { ...candidate, action: ['BUY_NO'] }, { ...candidate, action: { toString: null } }, weather])
    assert.equal(researchOpportunity(bad), null);
  assert.deepEqual(researchOpportunities(null), []);
});

test('unvalidated backend best trade is unavailable and exposed only as research, even if upstream says LIVE', async t => {
  const calls = feeds(t, { available: true, status: 'LIVE', opportunity: candidate });
  const result = await invoke(bestTrade);
  assert.equal(result.available, false);
  assert.equal(result.status, 'RESEARCH_ONLY');
  assert.equal(result.opportunity, undefined);
  assert.equal(result.research_opportunity.ticker, candidate.ticker);
  assert.equal(result.research_opportunity.estimated_probability, candidate.estimated_probability);
  assert.equal(result.research_opportunity.validation.status, 'research_only');
  assert.equal(calls.length, 1, 'do not replace rejected validation with a different local pick');
});

test('a backend validation label without a reviewed study cannot release a trade', async t => {
  const validated = { ...candidate, validation: { status: 'validated' } };
  const backend = { available: true, status: 'LIVE', opportunity: validated };
  const calls = feeds(t, backend);
  const result = await invoke(bestTrade);
  assert.equal(result.available, false);
  assert.equal(result.opportunity, undefined);
  assert.equal(result.research_opportunity.recommended_contracts, null);
  assert.equal(calls.length, 1);
  backend.opportunity = weather;
  const excluded = await invoke(bestTrade);
  assert.equal(excluded.available, false);
  assert.equal(excluded.opportunity, undefined);
  assert.equal(excluded.research_opportunity, undefined);
  backend.available = false;
  backend.opportunity = validated;
  assert.equal((await invoke(bestTrade)).available, false, 'validation cannot override upstream unavailability');
});

test('local BTC best-trade and both candidate lists remain research-only without changing their estimates', async t => {
  feeds(t, null, [book, noBook]);
  const best = await invoke(bestTrade);
  assert.equal(best.available, false);
  assert.equal(best.status, 'RESEARCH_ONLY');
  assert.equal(best.opportunity, undefined);
  assert.equal(best.research_opportunity.ticker, book.ticker);
  assert.equal(best.research_opportunity.validation.status, 'research_only');
  const list = await invoke(opportunities);
  assert.equal(list.status, 'RESEARCH_ONLY');
  assert.equal(list.count, 1);
  assert.equal(list.opportunities.length, 1);
  assert.equal(list.likelyWinners.length, 1);
  assert.equal(list.opportunities[0].estimated_probability, best.research_opportunity.estimated_probability);
  assert.equal(list.likelyWinners[0].estimated_probability, '0.7584');
  for (const item of [...list.opportunities, ...list.likelyWinners]) assert.equal(item.validation.status, 'research_only');
});

test('proxy opportunities and likelyWinners both exclude weather, recompute counts and carry independent validation', async t => {
  const validated = { ...candidate, ticker: 'KXBTC-99DEC2020-B45250', validation: { status: 'validated' } };
  const backend = { status: 'LIVE', count: 99,
    opportunities: [candidate, weather, null, validated],
    likelyWinners: [{ ...candidate, validation: { status: 'unknown' } }, weather, 'bad'],
  };
  feeds(t, backend);
  const list = await invoke(opportunities);
  assert.equal(list.status, 'RESEARCH_ONLY');
  assert.equal(list.count, 2);
  assert.equal(list.opportunities[0].validation.status, 'research_only');
  assert.equal(list.opportunities[1].validation.status, 'research_only');
  assert.equal(list.likelyWinners.length, 1);
  assert.equal(list.likelyWinners[0].validation.status, 'research_only');
  assert.equal(list.likelyWinners[0].estimated_probability, candidate.estimated_probability);
  assert.equal(backend.count, 99);
  assert.equal(backend.opportunities[0].validation, undefined);
});

test('a zero-count proxy with only likelyWinners still gets filtered and tagged without local substitution', async t => {
  const backend = { count: 0, opportunities: [], likelyWinners: [candidate, weather] };
  const calls = feeds(t, backend);
  const list = await invoke(opportunities);
  assert.equal(list.count, 0);
  assert.equal(list.status, 'RESEARCH_ONLY');
  assert.equal(list.likelyWinners.length, 1);
  assert.equal(list.likelyWinners[0].validation.status, 'research_only');
  assert.equal(calls.length, 1);
  backend.likelyWinners = [weather];
  const empty = await invoke(opportunities);
  assert.equal(empty.status, 'NO_CANDIDATES');
  assert.deepEqual(empty.likelyWinners, []);
});

test('empty or fully excluded proxy lists retain the local research fallback', async t => {
  const backend = { count: 0, opportunities: [], likelyWinners: [] };
  const calls = feeds(t, backend, [book, noBook]);
  for (const excluded of [[], [weather]]) {
    backend.opportunities = excluded;
    backend.likelyWinners = excluded;
    const list = await invoke(opportunities);
    assert.equal(list.status, 'RESEARCH_ONLY');
    assert.equal(list.count, 1);
    assert.equal(list.opportunities[0].ticker, book.ticker);
    assert.equal(list.opportunities[0].validation.status, 'research_only');
    assert.equal(list.likelyWinners[0].ticker, noBook.ticker);
    assert.equal(list.likelyWinners[0].validation.status, 'research_only');
  }
  assert.equal(calls.filter(url => url.startsWith('https://api.exchange.coinbase.com/')).length, 2);
});
