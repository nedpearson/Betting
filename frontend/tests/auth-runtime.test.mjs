import { fileURLToPath } from 'node:url';
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const envBackup = {
  NODE_ENV: process.env.NODE_ENV,
  BOI_AUTH_URL: process.env.BOI_AUTH_URL,
  BOI_AUTH_PUBLISHABLE_KEY: process.env.BOI_AUTH_PUBLISHABLE_KEY,
  BOI_OWNER_USER_ID: process.env.BOI_OWNER_USER_ID,
  BOI_MODE: process.env.BOI_MODE,
  BOI_LIVE_EXECUTION_CONFIRMED: process.env.BOI_LIVE_EXECUTION_CONFIRMED,
};
const fetchBackup = globalThis.fetch;

before(() => {
  process.env.NODE_ENV = 'production';
  process.env.BOI_AUTH_URL = 'https://auth.example.test';
  process.env.BOI_AUTH_PUBLISHABLE_KEY = 'sb_publishable_test';
  process.env.BOI_OWNER_USER_ID = 'uuid-owner-001';
  process.env.BOI_MODE = 'intelligence_only';
  delete process.env.BOI_LIVE_EXECUTION_CONFIRMED;
});

after(() => {
  globalThis.fetch = fetchBackup;
  for (const [key, value] of Object.entries(envBackup)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

async function loadRoute(file) {
  const result = await build({
    entryPoints: [fileURLToPath(new URL('../api/' + file, import.meta.url))],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    logLevel: 'silent',
  });
  return import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].text).toString('base64'));
}

const authRoute = await loadRoute('auth.ts');
const ownerRoute = await loadRoute('orders.ts');
const portfolioRoute = await loadRoute('portfolio.ts');
const viewerRoute = await loadRoute('calibration.ts');
const watchlistRoute = authRoute;

function response() {
  const headers = new Map();
  return {
    statusCode: 200,
    body: null,
    headers,
    setHeader(key, value) { headers.set(String(key).toLowerCase(), value); return this; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
  };
}

function request(method = 'GET', cookie = '', body = {}) {
  return {
    method,
    headers: {
      host: 'betting.bridgebox.ai',
      origin: 'https://betting.bridgebox.ai',
      cookie,
    },
    body,
    query: {},
  };
}

function mockProvider(identity = 'uuid-viewer-001') {
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).endsWith('/auth/v1/user')) {
      assert.equal(init.headers.Authorization, 'Bearer valid-access-token');
      return new Response(JSON.stringify({
        id: identity, email: 'test@example.com',
        email_confirmed_at: '2026-12-01T00:00:00Z',
      }), { status: 200 });
    }
    throw new Error('Unexpected provider path: ' + url);
  };
}

test('API does not allow access without a verified login session', async () => {
  const res = response();
  await authRoute.default(request(), res);
  assert.equal(res.statusCode, 401);
  assert.match(res.body.error, /sign in/i);
});

test('mutating auth requests reject missing or foreign origins', async () => {
  const req = request('POST', '', { action: 'signup', email: 'test@example.com', password: 'validpassword' });
  req.headers.origin = 'https://attacker.example';
  const res = response();
  await authRoute.default(req, res);
  assert.equal(res.statusCode, 403);
});

test('viewer can authenticate but cannot use owner private account endpoints', async () => {
  mockProvider();
  const req = request('GET', 'boi_access=valid-access-token');
  const who = response();
  await authRoute.default(req, who);
  assert.equal(who.statusCode, 200);
  assert.equal(who.body.user.role, 'viewer');

  const port = response();
  await portfolioRoute.default(req, port);
  assert.equal(port.statusCode, 403);

  const trade = response();
  await ownerRoute.default(request('POST', 'boi_access=valid-access-token', {
    ticker: 'MOCK', side: 'yes', contracts: 1, limit_price: '0.20',
  }), trade);
  assert.equal(trade.statusCode, 403);
});

test('verified owner cannot place real-money orders without explicit live-mode gates', async () => {
  mockProvider('uuid-owner-001');
  const owner = response();
  await authRoute.default(request('GET', 'boi_access=valid-access-token'), owner);
  assert.equal(owner.body.user.role, 'owner');

  const trade = response();
  await ownerRoute.default(request('POST', 'boi_access=valid-access-token', {
    ticker: 'KXTEST', side: 'yes', contracts: 1, limit_price: '0.20',
  }), trade);
  assert.equal(trade.statusCode, 403);
  assert.equal(trade.body.status, 'REJECTED');
  assert.match(trade.body.reason, /real.money/i);
});

test('invalid or unconfirmed identity fails closed', async () => {
  globalThis.fetch = async () => new Response(JSON.stringify({ id: 'uuid-owner-001', email: 'x@example.com' }), { status: 200 });
  const res = response();
  await authRoute.default(request('GET', 'boi_access=valid-access-token'), res);
  assert.equal(res.statusCode, 401);
});

test('signup requires valid email, sufficiently strong password, and cross-site request protection', async () => {
  const res = response();
  await authRoute.default(request('POST', '', {
    action: 'signup', email: 'invalid', password: 'tiny',
  }), res);
  assert.equal(res.statusCode, 400);
});

test('visitor endpoints require authentication rather than claiming model calibration', async () => {
  const res = response();
  await viewerRoute.default(request(), res);
  assert.equal(res.statusCode, 401);
});

test('verified visitor can read only their authenticated watchlist', async () => {
  let queriedUrl = '';
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).endsWith('/auth/v1/user')) {
      return new Response(JSON.stringify({
        id: 'uuid-viewer-001', email: 'viewer@example.com',
        email_confirmed_at: '2026-12-01T00:00:00Z',
      }), { status: 200 });
    }
    if (String(url).includes('/rest/v1/user_watchlists')) {
      queriedUrl = String(url);
      assert.equal(init.headers.Authorization, 'Bearer valid-access-token');
      return new Response(JSON.stringify([{ ticker: 'KXTEST-ABC' }]), { status: 200 });
    }
    throw new Error('unexpected call');
  };
  const res = response();
  const req = request('GET', 'boi_access=valid-access-token');
  req.query.resource = 'watchlist';
  await watchlistRoute.default(req, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.tickers, ['KXTEST-ABC']);
  assert.match(queriedUrl, /select=ticker,created_at/);
});

test('watchlist writes derive user ID from verified session, not client body', async () => {
  let body = null;
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).endsWith('/auth/v1/user')) {
      return new Response(JSON.stringify({
        id: 'uuid-viewer-001', email: 'viewer@example.com',
        email_confirmed_at: '2026-12-01T00:00:00Z',
      }), { status: 200 });
    }
    if (String(url).includes('/rest/v1/user_watchlists')) {
      body = JSON.parse(init.body);
      return new Response(null, { status: 201 });
    }
    throw new Error('unexpected call');
  };
  const res = response();
  const req = request('POST', 'boi_access=valid-access-token', {
    user_id: 'uuid-owner-001', ticker: 'KXTEST-ABC',
  });
  req.query.resource = 'watchlist';
  await watchlistRoute.default(req, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(body, { user_id: 'uuid-viewer-001', ticker: 'KXTEST-ABC' });
});

test('public signup rejects missing adult declaration before calling the provider', async () => {
  globalThis.fetch = async () => { throw new Error('Provider should not be contacted'); };
  const res = response();
  await authRoute.default(request('POST', '', {
    action: 'signup', email: 'valid@example.com', password: 'long-enough-password',
  }), res);
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error, /at least 18/i);
});
