import { fileURLToPath } from 'node:url';
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const environmentKeys = ['NODE_ENV', 'BOI_AUTH_URL', 'BOI_AUTH_PUBLISHABLE_KEY', 'BOI_OWNER_USER_ID', 'BOI_PUBLIC_URL'];
const environment = Object.fromEntries(environmentKeys.map((key) => [key, process.env[key]]));
const originalFetch = globalThis.fetch;
let route;

before(async () => {
  process.env.NODE_ENV = 'production';
  process.env.BOI_AUTH_URL = 'https://auth.example.test';
  process.env.BOI_AUTH_PUBLISHABLE_KEY = 'sb_publishable_test';
  process.env.BOI_OWNER_USER_ID = 'owner-id';
  process.env.BOI_PUBLIC_URL = 'https://betting.bridgebox.ai';
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('../api/auth.ts', import.meta.url))],
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
  });
  route = (await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].text).toString('base64'))).default;
});

beforeEach(() => {
  globalThis.fetch = async () => { throw new Error('Unexpected provider call'); };
});

after(() => {
  globalThis.fetch = originalFetch;
  for (const [key, value] of Object.entries(environment)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function request(body = {}, method = 'POST', cookie = '') {
  return {
    method, query: {}, body,
    headers: { host: 'betting.bridgebox.ai', origin: 'https://betting.bridgebox.ai', cookie },
  };
}

function response() {
  return {
    statusCode: 200, body: null, headers: new Map(),
    setHeader(key, value) { this.headers.set(key.toLowerCase(), value); return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

const confirmedUser = { id: 'member-id', email: 'member@example.test', email_confirmed_at: '2026-12-01T00:00:00Z' };

test('successful signup requests the production redirect and waits for email confirmation without a session', async () => {
  let called = false;
  globalThis.fetch = async (url, init) => {
    called = true;
    const parsed = new URL(url);
    assert.equal(parsed.pathname, '/auth/v1/signup');
    assert.equal(parsed.searchParams.get('redirect_to'), 'https://betting.bridgebox.ai');
    assert.deepEqual(JSON.parse(init.body), { email: 'member@example.test', password: 'a-valid-test-password' });
    return json({ id: 'member-id', email: 'member@example.test', email_confirmed_at: null });
  };
  const res = response();
  await route(request({ action: 'signup', email: ' Member@Example.Test ', password: 'a-valid-test-password', is_adult: true }), res);
  assert.equal(called, true);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.authenticated, false);
  assert.match(res.body.message, /confirm/i);
  assert.equal(res.headers.has('set-cookie'), false);
});

test('password login issues HttpOnly secure cookies and the verified session resolves as the member', async () => {
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('/token?grant_type=password')) {
      assert.equal(JSON.parse(init.body).email, 'member@example.test');
      return json({ access_token: 'login-access', refresh_token: 'login-refresh', expires_in: 3600 });
    }
    assert.equal(String(url), 'https://auth.example.test/auth/v1/user');
    assert.equal(init.headers.Authorization, 'Bearer login-access');
    return json(confirmedUser);
  };
  const login = response();
  await route(request({ action: 'login', email: confirmedUser.email, password: 'a-valid-test-password' }), login);
  assert.equal(login.statusCode, 200);
  assert.equal(login.body.authenticated, true);
  assert.ok(login.headers.get('set-cookie').every((value) => /HttpOnly; SameSite=Lax; Secure/.test(value)));
  assert.equal(JSON.stringify(login.body).includes('login-access'), false);
  const session = response();
  await route(request({}, 'GET', 'boi_access=login-access; boi_refresh=login-refresh'), session);
  assert.deepEqual(session.body.user, { id: 'member-id', email: confirmedUser.email, role: 'viewer' });
});

test('caller-supplied valid email-link tokens cannot create or replace an application session', async () => {
  let calls = 0;
  globalThis.fetch = async (url) => {
    calls++;
    return String(url).includes('/token?grant_type=refresh_token')
      ? json({ access_token: 'other-person-access', refresh_token: 'other-person-refreshed', expires_in: 3600 })
      : json(confirmedUser);
  };
  const res = response();
  await route(request({ action: 'adopt', access_token: 'other-person-access', refresh_token: 'other-person-refresh' }), res);
  assert.equal(res.statusCode, 400);
  assert.equal(calls, 0);
  assert.equal(res.headers.has('set-cookie'), false);
  assert.equal(res.body.authenticated, undefined);
});

test('recovery validates the explicitly supplied email, updates the password, and requires normal sign-in', async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push([String(url), init.method]);
    assert.equal(init.headers.Authorization, 'Bearer recovery-access');
    if (String(url).endsWith('/user') && init.method === 'GET') return json(confirmedUser);
    if (String(url).endsWith('/user') && init.method === 'PUT') {
      assert.deepEqual(JSON.parse(init.body), { password: 'a-new-test-password' });
      return json(confirmedUser);
    }
    assert.equal(String(url), 'https://auth.example.test/auth/v1/logout');
    assert.equal(init.method, 'POST');
    return new Response(null, { status: 204 });
  };
  const res = response();
  await route(request({ action: 'reset', email: ' Member@Example.Test ', access_token: 'recovery-access',
    refresh_token: 'must-never-be-adopted', password: 'a-new-test-password' }), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.authenticated, false);
  assert.match(res.body.message, /sign in/i);
  assert.ok(res.headers.get('set-cookie').every((cookie) => /Max-Age=0$/.test(cookie)));
  assert.equal(calls.some(([url]) => url.includes('/token')), false);
  assert.equal(JSON.stringify(res.body).includes('recovery-access'), false);
});

test('a reset link belonging to another email cannot change that account or sign the browser into it', async () => {
  const methods = [];
  globalThis.fetch = async (url, init) => {
    methods.push(init.method);
    return String(url).includes('/token?grant_type=refresh_token')
      ? json({ access_token: 'other-person-access', refresh_token: 'other-person-refreshed', expires_in: 3600 })
      : json(confirmedUser);
  };
  const res = response();
  await route(request({ action: 'reset', email: 'visitor@example.test', access_token: 'other-person-access',
    refresh_token: 'other-person-refresh', password: 'a-new-test-password' }), res);
  assert.equal(res.statusCode, 400);
  assert.deepEqual(methods, ['GET']);
  assert.equal(res.headers.has('set-cookie'), false);
  assert.match(res.body.error, /email address/i);
});

test('reset requires a target email before contacting the provider', async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls++; return json(confirmedUser); };
  const res = response();
  await route(request({ action: 'reset', access_token: 'recovery-access', password: 'a-new-test-password' }), res);
  assert.equal(res.statusCode, 400);
  assert.equal(calls, 0);
});

test('expired and unconfirmed recovery identities cannot change a password', async () => {
  for (const identity of [null, { id: 'member-id', email: confirmedUser.email }]) {
    const methods = [];
    globalThis.fetch = async (url, init) => { methods.push(init.method); return json(identity || { error: 'expired' }, identity ? 200 : 401); };
    const res = response();
    await route(request({ action: 'reset', email: confirmedUser.email, access_token: 'invalid-recovery', password: 'a-new-test-password' }), res);
    assert.equal(res.statusCode, 401);
    assert.deepEqual(methods, ['GET']);
    assert.equal(res.headers.has('set-cookie'), false);
  }
});

test('a rejected password change does not claim success or adopt a recovery session', async () => {
  const methods = [];
  globalThis.fetch = async (url, init) => {
    methods.push(init.method);
    return init.method === 'GET' ? json(confirmedUser) : json({ message: 'Password rejected' }, 422);
  };
  const res = response();
  await route(request({ action: 'reset', email: confirmedUser.email, access_token: 'recovery-access', password: 'a-new-test-password' }), res);
  assert.equal(res.statusCode, 400);
  assert.deepEqual(methods, ['GET', 'PUT']);
  assert.equal(res.body.success, undefined);
  assert.equal(res.headers.has('set-cookie'), false);
});

test('expired access is refreshed and the new session identity is verified before returning it', async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push(String(url));
    if (String(url).includes('/token?grant_type=refresh_token')) {
      assert.deepEqual(JSON.parse(init.body), { refresh_token: 'valid-refresh' });
      return json({ access_token: 'renewed-access', refresh_token: 'renewed-refresh', expires_in: 3600 });
    }
    return init.headers.Authorization === 'Bearer expired-access'
      ? json({ error: 'expired' }, 401)
      : json(confirmedUser);
  };
  const res = response();
  const req = request({}, 'GET', 'boi_access=expired-access; boi_refresh=valid-refresh');
  await route(req, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.user.id, 'member-id');
  assert.equal(req.boiVerifiedAccessToken, 'renewed-access');
  assert.equal(calls.filter((url) => url.endsWith('/user')).length, 2);
  assert.ok(res.headers.get('set-cookie').some((cookie) => cookie.startsWith('boi_refresh=renewed-refresh;')));
});

test('logout asks the provider to revoke the current session and expires both browser cookies', async () => {
  let called = false;
  globalThis.fetch = async (url, init) => {
    called = true;
    assert.equal(String(url), 'https://auth.example.test/auth/v1/logout');
    assert.equal(init.headers.Authorization, 'Bearer current-access');
    return new Response(null, { status: 204 });
  };
  const res = response();
  await route(request({ action: 'logout' }, 'POST', 'boi_access=current-access'), res);
  assert.equal(called, true);
  assert.equal(res.statusCode, 200);
  assert.ok(res.headers.get('set-cookie').every((cookie) => /Max-Age=0$/.test(cookie)));
});

test('non-object JSON bodies return a client error instead of throwing', async () => {
  for (const body of ['null', '[]', 'true']) {
    const res = response();
    await route(request(body), res);
    assert.equal(res.statusCode, 400);
  }
});
