import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const bundle = await build({
  entryPoints: [fileURLToPath(new URL('./api/_member_oauth.ts', import.meta.url))],
  bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
});
const { memberOAuth } = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));

const who = { id: randomUUID(), role: 'client', status: 'active', feeVersion: 2, acceptedVersion: 2, syncEnabled: true };
const issuer = 'https://api.elections.kalshi.com';
const session = 'app=existing; HttpOnly';
const access = 'test-access';
const refresh = 'test-refresh';

function setup(t) {
  const env = { BOI_MEMBER_GATE: randomBytes(32).toString('base64url'), KALSHI_CLIENT_SYNC: 'true',
    KALSHI_CLIENT_PILOT_IDS: 'all', VERCEL_ENV: 'production' };
  for (const [name, value] of Object.entries(env)) {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
  }
  const store = {
    row: null, issued: [], revoked: [], bearers: [], ops: [],
    async rpc(op, args) {
      store.ops.push(op);
      if (op === 'connection') return store.row || {};
      if (op === 'unlink') {
        const old = store.row;
        store.row = null;
        return old ? { sealed: old.sealed } : {};
      }
      if ((op === 'link' && !store.row && !args.revision) ||
          (op === 'rotate' && store.row && args.revision === store.row.revision)) {
        store.row = { sealed: args.sealed, revision: randomUUID() };
        return { success: true };
      }
      return { error: 'version' };
    },
  };
  store.fetch = t.mock.method(globalThis, 'fetch', async (url, { body, headers }) => {
    if (url === issuer + '/v1/oauth/token') {
      store.issued.push(Object.fromEntries(body));
      await store.onExchange?.();
      if (store.exchangeError) throw new Error('sensitive-token');
      return Response.json({
        access_token: access + store.issued.length, refresh_token: refresh + store.issued.length,
        token_type: 'bearer', expires_in: store.short && store.issued.length === 1 ? 10 : 1800,
      });
    }
    if (url === issuer + '/v1/oauth/revoke') {
      store.revoked.push(body.get('token'));
      return new Response(null, { status: store.revokeError ? 503 : 200 });
    }
    if (url !== issuer + '/mcp') throw new Error('Unexpected endpoint');
    const { method, params, id } = JSON.parse(body);
    store.bearers.push(headers.Authorization);
    const reply = result => Response.json({ jsonrpc: '2.0', id, result });
    if (method === 'initialize') return reply({ protocolVersion: '2025-11-25', capabilities: { tools: {} } });
    if (method === 'notifications/initialized') return new Response(null, { status: 202 });
    await store.onRead?.();
    return reply({ structuredContent: params.name === 'get_balance' ? { balance: 10, portfolio_value: 20 } :
      { market_positions: [{ ticker: 'KX-TEST', position_fp: '-1' }] } });
  });
  return store;
}

async function call(store, op, changes = {}) {
  const { cookie = '', query = '', user = {}, host = 'betting.bridgebox.ai', proto = 'https' } = changes;
  const req = {
    method: ['connect', 'disconnect'].includes(op) ? 'POST' : 'GET',
    headers: { cookie, host, 'x-forwarded-proto': proto },
    url: '/api/members?op=' + op + query,
  };
  const res = {
    headers: { 'Set-Cookie': session },
    getHeader(name) { return this.headers[name]; },
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.code = code; return this; },
    json(body) { this.body = body; },
    end() {},
  };
  await memberOAuth(req, res, op, { ...who, ...user }, store.rpc);
  assert.match(res.headers['Cache-Control'], /no-store/);
  assert.equal(res.headers['Referrer-Policy'], 'no-referrer');
  assert.doesNotMatch(JSON.stringify(res), /test-access|test-refresh|sensitive-token|code_verifier|access_token/);
  return res;
}

async function start(store) {
  const res = await call(store, 'connect');
  assert.equal(res.code, 200);
  const [old, setCookie] = res.headers['Set-Cookie'];
  assert.equal(old, session);
  assert.match(setCookie, /^__Host-boi-kalshi=.+; Path=\/; Max-Age=600; HttpOnly; Secure; SameSite=Lax$/);
  const cookie = setCookie.split(';')[0];
  const url = new URL(res.body.url);
  const state = url.searchParams.get('state');
  assert.ok(state && !cookie.includes(state) && !store.row.sealed.includes(state));
  return { cookie, query: '&' + new URLSearchParams({ state, code: 'fixture-code', iss: issuer }),
    challenge: url.searchParams.get('code_challenge') };
}

async function finish(store, flow, success = true) {
  const res = await call(store, 'callback', flow);
  assert.equal(res.code, 303);
  assert.equal(res.headers.Location, success ? '/?kalshi=connected' : '/?kalshi=failed');
  assert.equal(res.headers['Set-Cookie'][0], session);
  assert.match(res.headers['Set-Cookie'][1], /Max-Age=0/);
  assert.equal(res.body, undefined);
}

test('client role, active status, fee consent, provider switch and production host are all required', async t => {
  const store = setup(t);
  for (const overrides of [
    { user: { role: 'owner' } }, { user: { status: 'suspended' } }, { user: { status: 'pending' } },
    { user: { acceptedVersion: null } }, { user: { acceptedVersion: 1 } }, { user: { syncEnabled: false } },
    { host: 'other.test' }, { proto: 'http' },
  ]) {
    assert.equal((await call(store, 'connect', overrides)).code, 403);
    assert.equal((await call(store, 'portfolio', overrides)).code, 403);
  }
  assert.equal((await call(store, 'disconnect', { user: { role: 'owner' } })).code, 403);
  assert.deepEqual(store.ops, []);
  process.env.BOI_MEMBER_GATE = 'short';
  assert.equal((await call(store, 'connect')).code, 503);
  assert.equal(store.row, null);
  assert.equal(store.fetch.mock.callCount(), 0);
});

test('pilot allows only named members and rechecks callbacks and reads without blocking disconnect', async t => {
  const store = setup(t);
  const otherId = randomUUID();
  process.env.KALSHI_CLIENT_PILOT_IDS = otherId;
  assert.equal((await call(store, 'connect')).code, 403);
  assert.equal((await call(store, 'portfolio')).code, 403);
  assert.deepEqual(store.ops, []);

  process.env.KALSHI_CLIENT_PILOT_IDS = otherId + ', ' + who.id.toUpperCase();
  const flow = await start(store);
  delete process.env.KALSHI_CLIENT_PILOT_IDS;
  await finish(store, flow, false);
  assert.equal(store.fetch.mock.callCount(), 0);

  process.env.KALSHI_CLIENT_PILOT_IDS = who.id;
  await finish(store, await start(store));
  assert.equal((await call(store, 'portfolio')).body.connected, true);
  const requests = store.fetch.mock.callCount();
  process.env.KALSHI_CLIENT_PILOT_IDS = otherId;
  assert.equal((await call(store, 'portfolio')).code, 403);
  assert.equal(store.fetch.mock.callCount(), requests);
  assert.equal((await call(store, 'disconnect', { user: { syncEnabled: false } })).body.revoked, true);
  assert.equal(store.row, null);
  assert.deepEqual(store.revoked.sort(), ['test-access1', 'test-refresh1']);
});

test('empty, malformed or mixed pilot settings cannot enable access even with a matching ID', async t => {
  const store = setup(t);
  delete process.env.KALSHI_CLIENT_PILOT_IDS;
  assert.equal((await call(store, 'connect')).code, 403);
  for (const value of ['', ' ', 'ALL', ' all ', '*', 'all,' + who.id, who.id + ',',
    who.id + ',invalid', who.id + ',00000000-0000-0000-0000-000000000000']) {
    process.env.KALSHI_CLIENT_PILOT_IDS = value;
    assert.equal((await call(store, 'connect')).code, 403);
  }
  process.env.KALSHI_CLIENT_PILOT_IDS = 'all';
  assert.equal((await call(store, 'connect', { user: { id: 'invalid' } })).code, 403);
  process.env.KALSHI_CLIENT_SYNC = 'false';
  assert.equal((await call(store, 'connect')).code, 403);
  assert.deepEqual(store.ops, []);
  assert.equal(store.fetch.mock.callCount(), 0);
});

test('callback requires an intact, unexpired cookie, matching state, issuer, client identity and fee version', async t => {
  const store = setup(t);
  const flow = await start(store);
  const { cookie, query } = flow;
  for (const changes of [
    { cookie: '' }, { cookie: cookie + 'x' }, { cookie: cookie + '; ' + cookie },
    { query: query.replace('state=', 'state=invalid') }, { query: query + '&code=duplicate' },
    { query: query + '&error=access_denied' }, { query: query.split('&iss')[0] },
    { query: query.replace('kalshi.com', 'other.test') },
    { user: { id: randomUUID() } }, { user: { feeVersion: 3, acceptedVersion: 3 } },
    { user: { status: 'suspended' } },
  ]) await finish(store, { ...flow, ...changes }, false);
  const now = Date.now();
  t.mock.method(Date, 'now', () => now + 601_000);
  await finish(store, flow, false);
  assert.equal(store.fetch.mock.callCount(), 0);
});

test('only newest flow works once, stores encrypted user-bound tokens, and returns a limited snapshot', async t => {
  const store = setup(t);
  const first = await start(store);
  const next = await start(store);
  assert.deepEqual((await call(store, 'portfolio')).body, { connected: false });
  await finish(store, first, false);
  await finish(store, next);
  await finish(store, next, false);
  assert.equal(store.issued.length, 1);
  const verifier = store.issued[0].code_verifier;
  assert.equal(createHash('sha256').update(verifier).digest('base64url'), next.challenge);
  assert.ok(!next.cookie.includes(verifier));
  assert.doesNotMatch(store.row.sealed, /test-access|test-refresh/);
  assert.equal((await call(store, 'connect')).code, 409);
  assert.equal((await call(store, 'portfolio', { user: { id: randomUUID() } })).code, 503);
  assert.deepEqual(store.bearers, []);
  const res = await call(store, 'portfolio');
  assert.equal(res.body.connected, true);
  assert.equal(res.body.portfolio.balanceCents, 10);
  assert.deepEqual(res.body.portfolio.positions, [{ ticker: 'KX-TEST', side: 'no', quantity: 1 }]);
  assert.ok(store.bearers.every(x => x === 'Bearer test-access1'));
  store.row.sealed += 'x';
  assert.equal((await call(store, 'portfolio')).code, 503);
});

test('simultaneous callbacks consume only one revision and an exchange failure cannot replay', async t => {
  const store = setup(t);
  const flow = await start(store);
  store.exchangeError = true;
  await Promise.all([finish(store, flow, false), finish(store, flow, false)]);
  assert.equal(store.issued.length, 1);
  store.exchangeError = false;
  await finish(store, flow, false);
  assert.equal(store.issued.length, 1);
  await finish(store, await start(store));
});

test('pending links and tokens can be removed even when suspended or provider disabled', async t => {
  const store = setup(t);
  const flow = await start(store);
  await call(store, 'disconnect');
  await finish(store, flow, false);
  assert.deepEqual(store.issued, []);
  await finish(store, await start(store));
  process.env.KALSHI_CLIENT_SYNC = 'false';
  store.revokeError = true;
  const res = await call(store, 'disconnect', { user: { status: 'suspended', acceptedVersion: null, syncEnabled: false } });
  assert.equal(res.code, 200);
  assert.equal(res.body.revoked, false);
  assert.equal(store.row, null);
  assert.deepEqual(store.revoked.sort(), ['test-access1', 'test-refresh1']);
});

test('refresh claims a lease, keeps tokens private, and disconnect revokes the new grant', async t => {
  const store = setup(t);
  store.short = true;
  await finish(store, await start(store));
  const [a,b] = await Promise.all([call(store, 'portfolio'), call(store, 'portfolio')]);
  assert.deepEqual([a.code,b.code].sort(), [200,503]);
  assert.equal(store.issued.length, 2);
  assert.equal(store.issued[1].refresh_token, 'test-refresh1');
  assert.ok(store.bearers.every(x => x === 'Bearer test-access2'));
  assert.equal((await call(store, 'disconnect')).body.revoked, true);
  assert.deepEqual(store.revoked.sort(), ['test-access2', 'test-refresh2']);
});

test('a disconnect during code exchange or refresh cannot resurrect or disclose the connection', async t => {
  const store = setup(t);
  const flow = await start(store);
  store.onExchange = () => call(store, 'disconnect');
  await finish(store, flow, false);
  assert.equal(store.row, null);
  assert.deepEqual(store.revoked.sort(), ['test-access1', 'test-refresh1']);

  const other = setup(t);
  other.short = true;
  await finish(other, await start(other));
  other.onExchange = () => call(other, 'disconnect');
  assert.equal((await call(other, 'portfolio')).code, 503);
  assert.equal(other.row, null);
  assert.deepEqual(other.revoked.sort(), ['test-access1','test-access2','test-refresh1','test-refresh2']);
  assert.equal(other.bearers.length, 0);
});

test('a pending read is discarded if disconnected before delivery', async t => {
  const store = setup(t);
  await finish(store, await start(store));
  store.onRead = () => call(store, 'disconnect');
  const res = await call(store, 'portfolio');
  assert.equal(res.code, 503);
  assert.equal(res.body.portfolio, undefined);
});
