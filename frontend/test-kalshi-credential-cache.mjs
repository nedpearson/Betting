import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const originalFetch = globalThis.fetch;
const originalNow = Date.now;
const envNames = ['VERCEL', 'NODE_ENV', 'BOI_BACKEND_URL', 'VITE_BACKEND_URL', 'KALSHI_KEY_ID', 'KALSHI_PRIVATE_KEY', 'BOI_KALSHI_KEY_ID', 'BOI_KALSHI_PRIVATE_KEY', 'BOI_AUTH_URL', 'BOI_AUTH_PUBLISHABLE_KEY', 'BOI_OWNER_USER_ID'];
const originalEnv = Object.fromEntries(envNames.map(name => [name, process.env[name]]));
const fixtureCredentials = name => ({
  keyId: `fixture-key-${name}`,
  privateKeyPem: String(crypto.generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' })),
});
const accountA = fixtureCredentials('a');
const accountB = fixtureCredentials('b');
let moduleId = 0;

async function loadModule(path) {
  const built = await build({
    entryPoints: [fileURLToPath(new URL(path, import.meta.url))],
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
  });
  return import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}#test-${++moduleId}`);
}

function response(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

async function callHandler(handler, req) {
  const result = { status: 200, body: undefined, headers: {} };
  const res = {
    setHeader(name, value) { result.headers[name] = value; },
    status(value) { result.status = value; return res; },
    json(value) { result.body = value; return res; },
  };
  const exchangeFetch = globalThis.fetch;
  // Exercise the real owner gate with a verified fixture identity. Exchange mocks
  // remain isolated from the authentication provider and never use real accounts.
  globalThis.fetch = async (url, init) => String(url) === 'https://auth.example.test/auth/v1/user'
    ? response({ id: 'fixture-owner', email: 'owner@example.test', email_confirmed_at: '2026-12-01T00:00:00Z' })
    : exchangeFetch(url, init);
  try {
    await handler({
      ...req,
      headers: {
        host: 'betting.example.test', origin: 'https://betting.example.test',
        cookie: 'boi_access=fixture-session', ...req.headers,
      },
    }, res);
  } finally {
    globalThis.fetch = exchangeFetch;
  }
  return result;
}

beforeEach(() => {
  for (const name of envNames) delete process.env[name];
  process.env.VERCEL = '1';
  process.env.NODE_ENV = 'production';
  process.env.BOI_AUTH_URL = 'https://auth.example.test';
  process.env.BOI_AUTH_PUBLISHABLE_KEY = 'fixture-publishable-key';
  process.env.BOI_OWNER_USER_ID = 'fixture-owner';
  globalThis.fetch = async () => { throw new Error('Unexpected fetch: tests must provide an upstream fixture'); };
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  Date.now = originalNow;
  for (const name of envNames) {
    if (originalEnv[name] === undefined) delete process.env[name];
    else process.env[name] = originalEnv[name];
  }
});

test('balance requests always authenticate; different and repeated credentials cannot reuse an earlier balance', async () => {
  const { kalshiRequest } = await loadModule('./api/_kalshi.ts');
  const keys = [];
  globalThis.fetch = async (_url, options) => {
    const key = options.headers['KALSHI-ACCESS-KEY'];
    keys.push(key);
    return response({ balance: key === accountA.keyId ? 11781 : 4200 });
  };

  const first = await kalshiRequest('GET', '/portfolio/balance', undefined, accountA);
  const second = await kalshiRequest('GET', '/portfolio/balance', undefined, accountB);
  const repeated = await kalshiRequest('GET', '/portfolio/balance', undefined, accountB);
  assert.deepEqual([first.data.balance, second.data.balance, repeated.data.balance], [11781, 4200, 4200]);
  assert.deepEqual(keys, [accountA.keyId, accountB.keyId, accountB.keyId]);

  const invalid = await kalshiRequest('GET', '/portfolio/balance', undefined, { keyId: 'invalid-fixture', privateKeyPem: 'not a PEM key' });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.status, 400);
  assert.equal(keys.length, 3, 'invalid key is rejected locally rather than receiving the cached success');
});

test('settings supplied-key verification contacts Kalshi after a successful environment-key check', async () => {
  process.env.KALSHI_KEY_ID = accountA.keyId;
  process.env.KALSHI_PRIVATE_KEY = accountA.privateKeyPem;
  const { default: handler } = await loadModule('./api/settings/kalshi.ts');
  const keys = [];
  globalThis.fetch = async (_url, options) => {
    const key = options.headers['KALSHI-ACCESS-KEY'];
    keys.push(key);
    return key === accountA.keyId
      ? response({ balance: 11781, portfolio_value: 0 })
      : response({ error: { code: 'authentication_error', message: 'Authentication failed', details: 'INCORRECT_API_KEY_SIGNATURE' } }, 401);
  };

  const current = await callHandler(handler, { method: 'GET' });
  const supplied = await callHandler(handler, { method: 'POST', body: { key_id: accountB.keyId, private_key: accountB.privateKeyPem } });
  assert.equal(current.body.connected, true);
  assert.equal(supplied.status, 401);
  assert.equal(supplied.body.success, false);
  assert.equal(supplied.body.connected, false);
  assert.deepEqual(keys, [accountA.keyId, accountB.keyId]);
});

test('public market GET cache remains available but cannot satisfy an authenticated request', async () => {
  const { kalshiRequest } = await loadModule('./api/_kalshi.ts');
  let now = originalNow();
  Date.now = () => now;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, authenticated: Boolean(options.headers['KALSHI-ACCESS-KEY']) });
    return response({ market: { ticker: 'CACHE-FIXTURE', revision: calls.length } });
  };

  const publicFirst = await kalshiRequest('GET', '/markets/CACHE-FIXTURE');
  const publicAgain = await kalshiRequest('GET', '/markets/CACHE-FIXTURE');
  const authenticated = await kalshiRequest('GET', '/markets/CACHE-FIXTURE', undefined, accountA);
  const publicAfter = await kalshiRequest('GET', '/markets/CACHE-FIXTURE');
  assert.deepEqual([publicFirst.data.market.revision, publicAgain.data.market.revision, authenticated.data.market.revision, publicAfter.data.market.revision], [1, 1, 2, 1]);
  assert.deepEqual(calls.map(call => call.authenticated), [false, true]);
  now += 10000;
  const expired = await kalshiRequest('GET', '/markets/CACHE-FIXTURE');
  const otherQuery = await kalshiRequest('GET', '/markets/CACHE-FIXTURE?depth=2');
  assert.deepEqual([expired.data.market.revision, otherQuery.data.market.revision], [3, 4]);
});

test('account rate limits and network failures never masquerade as the last successful balance', async () => {
  const { kalshiRequest } = await loadModule('./api/_kalshi.ts');
  let calls = 0;
  let now = originalNow();
  Date.now = () => now;
  globalThis.fetch = async () => {
    calls += 1;
    if (calls === 1) return response({ balance: 11781 });
    if (calls === 2) return response({ error: { code: 'rate_limit_error', details: 'RATE_LIMITED' } }, 429);
    throw new Error('Fixture network outage');
  };

  assert.equal((await kalshiRequest('GET', '/portfolio/balance', undefined, accountA)).ok, true);
  now += 11000; // Exercise the old stale-balance fallback as well as the short-lived cache.
  const limited = await kalshiRequest('GET', '/portfolio/balance', undefined, accountB);
  const disconnected = await kalshiRequest('GET', '/portfolio/balance', undefined, accountA);
  assert.equal(limited.ok, false);
  assert.equal(limited.status, 429);
  assert.equal(limited.error_code, 'rate_limit_error');
  assert.equal(limited.error_details, 'RATE_LIMITED');
  assert.equal(disconnected.ok, false);
  assert.equal(disconnected.status, 503);
  assert.equal(limited.data, undefined);
  assert.equal(disconnected.data, undefined);
  assert.equal(calls, 3);
});

test('upstream authentication identifiers survive without arbitrary error metadata', async () => {
  const { kalshiRequest } = await loadModule('./api/_kalshi.ts');
  globalThis.fetch = async () => response({ error: {
    code: 'authentication_error', details: 'INCORRECT_API_KEY_SIGNATURE', message: 'Authentication failed',
    key_id: 'do-not-publish', signature: 'do-not-publish', headers: { authorization: 'do-not-publish' },
  } }, 401);
  const failed = await kalshiRequest('GET', '/portfolio/balance', undefined, accountA);
  assert.equal(failed.error_code, 'authentication_error');
  assert.equal(failed.error_details, 'INCORRECT_API_KEY_SIGNATURE');
  assert.equal(failed.error, 'Authentication failed');

  for (const unsafe of [accountA.privateKeyPem, '01234567-89ab-cdef-0123-456789abcdef', 'c2lnbmF0dXJl==', { signature: 'private' }, 'X'.repeat(65)]) {
    globalThis.fetch = async () => response({ error: { code: unsafe, details: unsafe } }, 401);
    const rejected = await kalshiRequest('GET', '/portfolio/balance', undefined, accountA);
    assert.equal(rejected.error_code, undefined);
    assert.equal(rejected.error_details, undefined);
    assert.equal(rejected.error, 'Kalshi HTTP 401');
  }
});

test('portfolio failed lookups publish only safe upstream identifiers and endpoint status', async () => {
  process.env.KALSHI_KEY_ID = accountA.keyId;
  process.env.KALSHI_PRIVATE_KEY = accountA.privateKeyPem;
  const { default: handler } = await loadModule('./api/portfolio.ts');
  let calls = 0;
  globalThis.fetch = async url => {
    calls += 1;
    const isBalance = new URL(url).pathname.endsWith('/balance');
    return response({ error: {
      code: 'authentication_error', details: isBalance ? 'INCORRECT_API_KEY_SIGNATURE' : { secret: 'do-not-publish' },
      message: 'do-not-publish', key_id: 'do-not-publish', signature: 'do-not-publish', headers: { authorization: 'do-not-publish' },
    } }, 401);
  };

  const result = await callHandler(handler, { method: 'GET' });
  assert.equal(result.status, 503);
  assert.equal(result.headers['Cache-Control'].includes('no-store'), true);
  assert.equal(calls, 4);
  assert.deepEqual(result.body.failed, ['balance', 'positions', 'orders', 'fills'].map(lookup => ({
    lookup, http_status: 401, error_code: 'authentication_error',
    ...(lookup === 'balance' ? { error_details: 'INCORRECT_API_KEY_SIGNATURE' } : {}),
  })));
  assert.equal(JSON.stringify(result.body).includes('do-not-publish'), false);
});

test('settings keeps successful GET and POST schemas, real zero, and fixed-dollar precision', async () => {
  process.env.KALSHI_KEY_ID = accountA.keyId;
  process.env.KALSHI_PRIVATE_KEY = accountA.privateKeyPem;
  const { default: handler } = await loadModule('./api/settings/kalshi.ts');
  const fixtures = [
    { data: { balance: 0, portfolio_value: 0 }, cash: '0.00', holdings: '0.00' },
    { data: { balance: 11781, portfolio_value: 250 }, cash: '117.81', holdings: '2.50' },
    { data: { balance: 11781, portfolio_value: 234, balance_dollars: '117.8123', portfolio_value_dollars: '2.3456' }, cash: '117.8123', holdings: '2.3456' },
  ];
  for (const { data, cash, holdings } of fixtures) {
    globalThis.fetch = async () => response(data);
    const current = await callHandler(handler, { method: 'GET' });
    assert.equal(current.status, 200);
    assert.deepEqual(current.body, {
      connected: true, key_id: `${accountA.keyId.slice(0, 8)}...${accountA.keyId.slice(-4)}`,
      balance: data, balance_dollars: cash, portfolio_value_dollars: holdings,
      mode: 'live', verified_at: current.body.verified_at,
    });
    assert.equal(Number.isFinite(Date.parse(current.body.verified_at)), true);
    const supplied = await callHandler(handler, { method: 'POST', body: { key_id: accountA.keyId, private_key: accountA.privateKeyPem } });
    assert.equal(supplied.status, 200);
    assert.deepEqual(supplied.body, {
      success: true, connected: true, key_id: `${accountA.keyId.slice(0, 8)}...`,
      balance: data.balance, balance_dollars: cash,
      message: 'Kalshi account authenticated successfully with exchange!',
    });
  }
});

test('settings GET clears a verified connection after auth rejection, rate limits, or network failures', async () => {
  process.env.KALSHI_KEY_ID = accountA.keyId;
  process.env.KALSHI_PRIVATE_KEY = accountA.privateKeyPem;
  const { default: handler } = await loadModule('./api/settings/kalshi.ts');
  for (const status of [401, 403, 429, 500, 'network']) {
    globalThis.fetch = async () => response({ balance: 11781, portfolio_value: 0 });
    assert.equal((await callHandler(handler, { method: 'GET' })).body.connected, true);
    globalThis.fetch = async () => {
      if (status === 'network') throw new Error('Fixture network outage');
      return response({ error: { code: 'fixture_error', message: 'Fixture exchange failure' } }, status);
    };
    const failed = await callHandler(handler, { method: 'GET' });
    assert.equal(failed.status, 200, 'status document must clear existing res.ok-only consumers');
    assert.equal(failed.body.connected, false, `upstream ${status}`);
    assert.equal(failed.body.balance, null);
    assert.equal(failed.body.mode, [401, 403].includes(status) ? 'unauthenticated' : 'unavailable');
    assert.equal(failed.body.verified_at, undefined);
    assert.equal(failed.body.balance_dollars, undefined);
    assert.equal(typeof failed.body.error, 'string');
  }
  process.env.KALSHI_PRIVATE_KEY = 'invalid fixture key';
  globalThis.fetch = async () => { throw new Error('Signing failure must not reach upstream'); };
  const invalidKey = await callHandler(handler, { method: 'GET' });
  assert.equal(invalidKey.body.connected, false);
  assert.equal(invalidKey.body.mode, 'unauthenticated');
});

test('settings GET and POST reject malformed balances without inventing zero or falling back from malformed dollars', async () => {
  process.env.KALSHI_KEY_ID = accountA.keyId;
  process.env.KALSHI_PRIVATE_KEY = accountA.privateKeyPem;
  const { default: handler } = await loadModule('./api/settings/kalshi.ts');
  const malformed = [
    null, {}, [], { error: { message: 'not a balance' } },
    { portfolio_value: 0 }, { balance: 0 },
    ...[null, '', '11781', false, 1.5, Number.MAX_SAFE_INTEGER + 1].map(balance => ({ balance, portfolio_value: 0 })),
    { balance: 0, portfolio_value: null },
    ...[null, '', ' ', 'NaN', 'Infinity', '9'.repeat(400), false, 0, {}].map(balance_dollars => ({ balance: 0, portfolio_value: 0, balance_dollars })),
    { balance: 0, portfolio_value: 0, portfolio_value_dollars: '' },
  ];
  for (const data of malformed) {
    globalThis.fetch = async () => response(data);
    for (const method of ['GET', 'POST']) {
      const failed = await callHandler(handler, { method, body: { key_id: accountA.keyId, private_key: accountA.privateKeyPem } });
      assert.equal(failed.status, method === 'GET' ? 200 : 502);
      assert.equal(failed.body.connected, false);
      assert.equal(failed.body.verified_at, undefined);
      assert.equal(failed.body.balance_dollars, undefined);
      assert.equal(failed.body.error, 'Kalshi returned incomplete or invalid balance data.');
      if (method === 'GET') {
        assert.equal(failed.body.balance, null);
        assert.equal(failed.body.mode, 'unavailable');
      } else assert.equal(failed.body.success, false);
    }
  }
  globalThis.fetch = async () => new Response('not JSON', { status: 200 });
  assert.equal((await callHandler(handler, { method: 'GET' })).body.connected, false);
});

test('supplied-key verification distinguishes rejected credentials from unavailable verification', async () => {
  const { default: handler } = await loadModule('./api/settings/kalshi.ts');
  for (const [upstream, expectedStatus] of [[401, 401], [403, 403], [429, 429], [500, 503], ['network', 503]]) {
    globalThis.fetch = async () => {
      if (upstream === 'network') throw new Error('Fixture network outage');
      return response({ error: { message: 'Fixture verification failure' } }, upstream);
    };
    const failed = await callHandler(handler, { method: 'POST', body: { key_id: accountA.keyId, private_key: accountA.privateKeyPem } });
    assert.equal(failed.status, expectedStatus);
    assert.equal(failed.body.success, false);
    assert.equal(failed.body.connected, false);
    assert.equal(failed.body.verified_at, undefined);
  }
});

test('supplied-key verification rejects empty or non-string inputs without contacting Kalshi', async () => {
  const { default: handler } = await loadModule('./api/settings/kalshi.ts');
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; throw new Error('Invalid input must not reach Kalshi'); };
  for (const body of [{}, { key_id: ' ', private_key: accountA.privateKeyPem }, { key_id: 123, private_key: accountA.privateKeyPem }, { key_id: accountA.keyId, private_key: {} }, { key_id: accountA.keyId, private_key: ' ' }]) {
    const failed = await callHandler(handler, { method: 'POST', body });
    assert.equal(failed.status, 400);
    assert.equal(failed.body.connected, false);
  }
  assert.equal(calls, 0);
});
test('authenticated transport retains abort support, no-store, and redirect rejection', async () => {
  const { kalshiRequest } = await loadModule('./api/_kalshi.ts');
  globalThis.fetch = async (url, options) => {
    assert.equal(url, 'https://external-api.kalshi.com/trade-api/v2/portfolio/balance');
    assert.equal(options.cache, 'no-store');
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(options.signal.aborted, false);
    return response({ balance: 0, portfolio_value: 0 });
  };
  assert.equal((await kalshiRequest('GET', '/portfolio/balance', undefined, accountA)).ok, true);
});
