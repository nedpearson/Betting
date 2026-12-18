import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  KALSHI_ISSUER, kalshiClientEnabled, authorizationUrl, exchangeCode,
  refreshTokens, revokeTokens, readPortfolio,
} from './api/_client_kalshi.ts';

const metadata = JSON.parse(await readFile(new URL('./public/kalshi-client.json', import.meta.url)));
const state = randomBytes(32).toString('base64url');
const verifier = randomBytes(32).toString('base64url');
const tokens = { accessToken: 'test-access', refreshToken: 'test-refresh', expiresAt: Date.now() + 3600000 };
const scope = 'read::mcp_portfolio';
const resource = 'https://api.elections.kalshi.com/mcp';
const tokenReply = { access_token: 'next-access', token_type: 'Bearer', expires_in: 3600, scope };

function setup(t, enabled = 'true') {
  const previous = process.env.KALSHI_CLIENT_SYNC;
  process.env.KALSHI_CLIENT_SYNC = enabled;
  t.after(() => {
    if (previous === undefined) delete process.env.KALSHI_CLIENT_SYNC;
    else process.env.KALSHI_CLIENT_SYNC = previous;
  });
  return t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected fetch'); });
}

test('client sync defaults closed, independent of personal Kalshi credentials', async t => {
  const fetch = setup(t, '');
  assert.equal(kalshiClientEnabled(), false);
  assert.throws(() => authorizationUrl(state, verifier), /disabled/);
  await assert.rejects(exchangeCode('x', verifier), /disabled/);
  await assert.rejects(refreshTokens(tokens), /disabled/);
  await assert.rejects(readPortfolio(tokens), /disabled/);
  assert.equal(fetch.mock.callCount(), 0);
});

test('the public CIMD and S256 authorization code request agree on a single read grant and callback', t => {
  setup(t);
  const url = new URL(authorizationUrl(state, verifier));
  const query = url.searchParams;
  assert.equal(KALSHI_ISSUER, 'https://api.elections.kalshi.com');
  assert.equal(url.origin + url.pathname, 'https://kalshi.com/oauth/authorize');
  assert.equal(metadata.client_id, 'https://betting.bridgebox.ai/kalshi-client.json');
  assert.equal(metadata.token_endpoint_auth_method, 'none');
  assert.equal(metadata.client_secret, undefined);
  assert.equal(metadata.scope, scope);
  assert.deepEqual(metadata.redirect_uris, ['https://betting.bridgebox.ai/api/members?op=callback']);
  assert.equal(query.get('client_id'), metadata.client_id);
  assert.equal(query.get('redirect_uri'), metadata.redirect_uris[0]);
  assert.equal(query.get('resource'), resource);
  assert.equal(query.get('scope'), scope);
  assert.equal(query.get('state'), state);
  assert.equal(query.get('code_challenge_method'), 'S256');
  assert.equal(query.get('code_challenge'), createHash('sha256').update(verifier).digest('base64url'));
  assert.equal(url.href.includes(verifier), false);
  assert.throws(() => authorizationUrl(state, 'short'));
  assert.throws(() => authorizationUrl('short', verifier));
});

test('exchange binds the code and verifier, rotation keeps the previous refresh token only if omitted', async t => {
  const fetch = setup(t);
  fetch.mock.mockImplementationOnce(() => Response.json({ ...tokenReply, refresh_token: tokens.refreshToken }));
  const before = Date.now();
  const next = await exchangeCode('test-code', verifier);
  assert.ok(next.expiresAt >= before + 3600000 && next.expiresAt <= Date.now() + 3600000);
  assert.equal(next.accessToken, tokenReply.access_token);
  assert.equal(next.refreshToken, tokens.refreshToken);
  const [endpoint, options] = fetch.mock.calls[0].arguments;
  assert.equal(endpoint, KALSHI_ISSUER + '/v1/oauth/token');
  assert.equal(options.redirect, 'error');
  assert.equal(options.cache, 'no-store');
  assert.deepEqual(Object.fromEntries(options.body), {
    client_id: metadata.client_id, resource, grant_type: 'authorization_code',
    code: 'test-code', code_verifier: verifier, redirect_uri: metadata.redirect_uris[0],
  });
  fetch.mock.mockImplementationOnce(() => Response.json(tokenReply));
  assert.equal((await refreshTokens(tokens)).refreshToken, tokens.refreshToken);
  assert.deepEqual(Object.fromEntries(fetch.mock.calls[1].arguments[1].body), {
    client_id: metadata.client_id, resource, grant_type: 'refresh_token', refresh_token: tokens.refreshToken, scope,
  });
  fetch.mock.mockImplementationOnce(() => Response.json({ ...tokenReply, refresh_token: 'rotated' }));
  assert.equal((await refreshTokens(tokens)).refreshToken, 'rotated');
});

test('reject write grants, expired, malformed and missing credentials without exposing secrets', async t => {
  const fetch = setup(t);
  await assert.rejects(refreshTokens({ ...tokens, refreshToken: undefined }));
  await assert.rejects(readPortfolio({ ...tokens, expiresAt: Date.now() - 1 }));
  await assert.rejects(readPortfolio({ ...tokens, accessToken: 'line\nbreak' }));
  assert.equal(fetch.mock.callCount(), 0);
  for (const patch of [{ scope: scope + ' write::mcp_alerts' }, { token_type: 'bad' }, { expires_in: -1 },
    { access_token: '' }, { error: 'provider detail' }]) {
    fetch.mock.mockImplementationOnce(() => Response.json({ ...tokenReply, ...patch }));
    await assert.rejects(exchangeCode('test-code', verifier), /portfolio unavailable/);
  }
  fetch.mock.mockImplementationOnce(() => new Response('test-refresh', { status: 401 }));
  await assert.rejects(refreshTokens(tokens), error => !error.message.includes('test-refresh'));
});

function mockMcp(fetch, holdings, error = false) {
  const requests = [];
  fetch.mock.mockImplementation((url, options) => {
    const payload = JSON.parse(options.body);
    requests.push({ url, headers: { ...options.headers }, payload, redirect: options.redirect, cache: options.cache });
    const rpc = (result, headers) => Response.json({ id: payload.id, jsonrpc: '2.0', result }, { headers });
    if (payload.method === 'initialize') {
      return rpc({ protocolVersion: '2025-11-25', capabilities: { tools: {} } }, { 'Mcp-Session-Id': 'session1' });
    }
    if (payload.method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (payload.params.name === 'get_balance') {
      return rpc({ structuredContent: { balance: 0, portfolio_value: 530, ignore: 'private-field' } });
    }
    return rpc({ isError: error, content: [{ type: 'text', text: JSON.stringify(holdings) }] });
  });
  return requests;
}

test('sync only calls prediction-market balance and unsettled positions for this member', async t => {
  const fetch = setup(t);
  const requests = mockMcp(fetch, {
    market_positions: [
      { ticker: 'ABC-DEF', position_fp: '-2.75', costs: 'private-field' },
      { ticker: 'NY-40.5', position_fp: '3.00' },
      { ticker: 'SKIP', position_fp: '0.00' },
    ],
  });
  const data = await readPortfolio(tokens);
  assert.deepEqual(data.positions, [
    { ticker: 'ABC-DEF', side: 'no', quantity: 2.75 },
    { ticker: 'NY-40.5', side: 'yes', quantity: 3 },
  ]);
  assert.equal(data.balanceCents, 0);
  assert.equal(data.portfolioValueCents, 530);
  assert.equal(data.partial, false);
  assert.ok(Number.isFinite(Date.parse(data.syncedAt)));
  assert.doesNotMatch(JSON.stringify(data), /private-field|test-access|test-refresh/);
  assert.deepEqual(requests.map(x => x.payload.method), ['initialize', 'notifications/initialized', 'tools/call', 'tools/call']);
  assert.deepEqual(requests.slice(2).map(x => x.payload.params), [
    { name: 'get_balance', arguments: {} },
    { name: 'get_positions', arguments: { settlement_status: 'unsettled', limit: 50 } },
  ]);
  for (const [i, request] of requests.entries()) {
    assert.equal(request.url, resource);
    assert.equal(request.cache, 'no-store');
    assert.equal(request.redirect, 'error');
    assert.equal(request.headers.Authorization, 'Bearer test-access');
    assert.equal(request.headers['MCP-Session-Id'], i ? 'session1' : undefined);
    assert.doesNotMatch(JSON.stringify(request), /test-refresh|KALSHI-ACCESS-KEY/);
  }
  await readPortfolio({ ...tokens, accessToken: 'other-client' });
  assert.equal(requests.length, 8);
  assert.equal(requests[4].headers['MCP-Session-Id'], undefined);
  assert.ok(requests.slice(4).every(x => x.headers.Authorization === 'Bearer other-client'));
});

test('malformed, truncated and oversized holdings never appear as a complete portfolio', async t => {
  const fetch = setup(t);
  for (const holdings of [{ market_positions: [], truncated: true },
    { market_positions: [{ ticker: '<svg>', position: '1' }, { ticker: 'ABC', position: '' }] }]) {
    mockMcp(fetch, holdings);
    const data = await readPortfolio(tokens);
    assert.equal(data.partial, true);
    assert.deepEqual(data.positions, []);
  }
  mockMcp(fetch, { positions: Array.from({length: 77}, (_,i) => ({ ticker: 'MARKET-' + i, position: 1 })) });
  const data = await readPortfolio(tokens);
  assert.equal(data.positions.length, 50);
  assert.equal(data.partial, true);
  mockMcp(fetch, { positions: [] }, true);
  await assert.rejects(readPortfolio(tokens), /unavailable/);
  mockMcp(fetch, { private: 'x'.repeat(550000) });
  await assert.rejects(readPortfolio(tokens), /unavailable/);
});

test('a streamed MCP response ignores progress and accepts only the matching reply', async t => {
  const fetch = setup(t);
  mockMcp(fetch, { market_positions: [] });
  const reply = JSON.stringify({
    jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-11-25', capabilities: { tools: {} } },
  });
  const stream = new ReadableStream({
    start(controller) {
      for (const chunk of [': keepalive\n\n', 'data: {"id":4}\n\n', 'data: ', reply, '\r\n\r', '\n']) {
        controller.enqueue(new TextEncoder().encode(chunk));
      }
    },
  });
  fetch.mock.mockImplementationOnce(() => new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } }));
  const data = await readPortfolio(tokens);
  assert.deepEqual(data.positions, []);
  assert.equal(data.partial, false);
});

test('a disconnect still attempts revocation of both tokens after disabling sync', async t => {
  const fetch = setup(t, 'false');
  fetch.mock.mockImplementation(() => new Response(null, {status: 200}));
  await revokeTokens(tokens);
  assert.deepEqual(fetch.mock.calls.map(({arguments:[url, options]}) =>
    [url, options.body.get('client_id'), options.body.get('token')]), [
    [KALSHI_ISSUER + '/v1/oauth/revoke', metadata.client_id, tokens.accessToken],
    [KALSHI_ISSUER + '/v1/oauth/revoke', metadata.client_id, tokens.refreshToken],
  ]);
  fetch.mock.mockImplementationOnce(() => new Response('private', {status: 401}));
  await assert.rejects(revokeTokens(tokens), /unavailable/);
  assert.equal(fetch.mock.callCount(), 4);
});
