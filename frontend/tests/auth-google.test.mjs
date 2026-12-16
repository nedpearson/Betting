import { fileURLToPath } from 'node:url';
import test, { after, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { build } from 'esbuild';

const keys = ['NODE_ENV', 'BOI_AUTH_URL', 'BOI_AUTH_PUBLISHABLE_KEY', 'BOI_OWNER_USER_ID', 'BOI_PUBLIC_URL', 'BOI_AUTH_OAUTH_SECRET'];
const savedEnvironment = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
const savedFetch = globalThis.fetch;
const savedNow = Date.now;
const oauthSecret = randomBytes(32).toString('base64');
const member = {
  id: 'google-member-id', email: 'member@example.test', email_confirmed_at: '2026-12-01T00:00:00Z',
  identities: [{ provider: 'google' }], app_metadata: { role: 'owner' },
};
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
  process.env.BOI_AUTH_OAUTH_SECRET = oauthSecret;
  Date.now = savedNow;
  globalThis.fetch = async () => { throw new Error('Unexpected provider request'); };
});

after(() => {
  globalThis.fetch = savedFetch;
  Date.now = savedNow;
  for (const [key, value] of Object.entries(savedEnvironment)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function request(body = {}, { method = 'POST', cookie = '', query = {}, host = 'betting.bridgebox.ai', origin = 'https://betting.bridgebox.ai' } = {}) {
  return { method, body, query, headers: { host, origin, cookie } };
}

function response() {
  return {
    statusCode: 200, body: null, headers: new Map(), ended: false,
    setHeader(name, value) { this.headers.set(name.toLowerCase(), value); return this; },
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
    end() { this.ended = true; return this; },
  };
}

function json(value, status = 200) {
  return new Response(JSON.stringify(value), { status });
}

function cookies(res) {
  return (res.headers.get('set-cookie') || []).map((value) => value.split(';')[0]).join('; ');
}

async function start(extra = {}) {
  const res = response();
  await route(request({ action: 'google-start', is_adult: true, ...extra }), res);
  assert.equal(res.statusCode, 200);
  const authorize = new URL(res.body.url);
  const callback = new URL(authorize.searchParams.get('redirect_to'));
  return { res, authorize, cookie: cookies(res), query: Object.fromEntries(callback.searchParams) };
}

async function callback(flow, code = 'valid-code', override = {}) {
  const res = response();
  await route(request({}, {
    method: 'GET', cookie: flow.cookie, origin: '', query: { ...flow.query, code }, ...override,
  }), res);
  return res;
}

function assertNoSession(res) {
  assert.equal((res.headers.get('set-cookie') || []).some((value) => /^boi_(access|refresh)=.+;/.test(value)), false);
  assert.equal(res.headers.get('location'), '/?auth_error=google#');
  assert.equal(res.statusCode, 303);
}

test('Google availability reflects provider settings and a valid app secret without exposing settings or credentials', async () => {
  let calls = 0;
  for (const enabled of [false, true, 'true']) {
    globalThis.fetch = async (url, init) => {
      calls++;
      assert.equal(String(url), 'https://auth.example.test/auth/v1/settings');
      assert.equal(init.headers.apikey, 'sb_publishable_test');
      return json({ external: { google: enabled }, internal_setting: 'not-public' });
    };
    const res = response();
    await route(request({}, { method: 'GET', query: { action: 'providers' } }), res);
    assert.deepEqual(res.body, { google: { available: enabled === true } });
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    assert.equal(res.headers.has('set-cookie'), false);
  }
  const providerCalls = calls;
  for (const secret of ['', 'invalid', randomBytes(16).toString('base64')]) {
    process.env.BOI_AUTH_OAUTH_SECRET = secret;
    const res = response();
    await route(request({}, { method: 'GET', query: { action: 'providers' } }), res);
    assert.deepEqual(res.body, { google: { available: false } });
  }
  assert.equal(calls, providerCalls);
});

test('Google start rejects foreign origins, missing age declaration, and unconfigured providers', async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls++; return json({ external: { google: false } }); };
  for (const origin of ['', 'https://attacker.example']) {
    const res = response();
    await route(request({ action: 'google-start', is_adult: true }, { origin }), res);
    assert.equal(res.statusCode, 403);
    assert.equal(res.headers.has('set-cookie'), false);
  }
  const age = response();
  await route(request({ action: 'google-start' }), age);
  assert.equal(age.statusCode, 400);
  assert.equal(calls, 0);
  const disabled = response();
  await route(request({ action: 'google-start', is_adult: true }), disabled);
  assert.equal(disabled.statusCode, 503);
  assert.equal(disabled.body.url, undefined);
  assert.equal(disabled.headers.has('set-cookie'), false);
});

test('Google start pins provider and callback, creates an S256 challenge, and issues only a protected transaction cookie', async () => {
  globalThis.fetch = async () => json({ external: { google: true } });
  const flow = await start({ redirect_to: 'https://attacker.example', provider: 'github', access_token: 'injected-token' });
  assert.equal(flow.authorize.origin, 'https://auth.example.test');
  assert.equal(flow.authorize.pathname, '/auth/v1/authorize');
  assert.equal(flow.authorize.searchParams.get('provider'), 'google');
  assert.equal(flow.authorize.searchParams.get('code_challenge_method'), 's256');
  assert.match(flow.authorize.searchParams.get('code_challenge'), /^[A-Za-z0-9_-]{43}$/);
  const redirect = new URL(flow.authorize.searchParams.get('redirect_to'));
  assert.equal(redirect.origin, 'https://betting.bridgebox.ai');
  assert.equal(redirect.pathname, '/api/auth');
  assert.equal(redirect.searchParams.get('action'), 'google-callback');
  assert.match(flow.query.state, /^[A-Za-z0-9_-]{43}$/);
  assert.match(flow.cookie, /^__Host-boi_google=/);
  assert.match(flow.res.headers.get('set-cookie')[0], /Path=\/; HttpOnly; SameSite=Lax; Secure; Max-Age=600$/);
  assert.doesNotMatch(flow.res.headers.get('set-cookie')[0], /Domain=/);
  assert.equal(Object.keys(flow.res.body).join(','), 'url');
  assert.equal(JSON.stringify(flow.res.body).includes('injected-token'), false);
  const otherHost = response();
  await route(request({ action: 'google-start', is_adult: true }, {
    host: 'unapproved-preview.example', origin: 'https://unapproved-preview.example',
  }), otherHost);
  assert.equal(otherHost.statusCode, 503);
});

test('uninitiated, mismatched, tampered, cross-host, and expired callbacks cannot create or replace a session', async () => {
  globalThis.fetch = async () => json({ external: { google: true } });
  const flow = await start();
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error('No exchange allowed'); };
  for (const override of [
    { cookie: 'boi_access=existing-session' },
    { query: { ...flow.query, state: randomBytes(32).toString('base64url'), code: 'valid-code' } },
    { query: { ...flow.query, state: [flow.query.state, 'extra'], code: 'valid-code' } },
    { cookie: flow.cookie.slice(0, 30) + (flow.cookie[30] === 'A' ? 'B' : 'A') + flow.cookie.slice(31) },
    { host: 'attacker.example' },
  ]) assertNoSession(await callback(flow, 'valid-code', override));
  Date.now = () => savedNow() + 601_000;
  assertNoSession(await callback(flow));
  assert.equal(calls, 0);
});

test('a valid Google callback uses its secret verifier and verifies identity before issuing HttpOnly sessions', async () => {
  globalThis.fetch = async () => json({ external: { google: true } });
  const flow = await start();
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push(String(url));
    if (String(url).endsWith('/token?grant_type=pkce')) {
      const body = JSON.parse(init.body);
      assert.equal(body.auth_code, 'valid-code');
      assert.match(body.code_verifier, /^[A-Za-z0-9_-]{43}$/);
      assert.equal(createHash('sha256').update(body.code_verifier).digest('base64url'), flow.authorize.searchParams.get('code_challenge'));
      assert.deepEqual(Object.keys(body).sort(), ['auth_code', 'code_verifier']);
      return json({ access_token: 'google-access', refresh_token: 'google-refresh', expires_in: 3600 });
    }
    assert.equal(String(url), 'https://auth.example.test/auth/v1/user');
    assert.equal(init.headers.Authorization, 'Bearer google-access');
    return json(member);
  };
  const res = await callback(flow);
  assert.equal(res.statusCode, 303);
  assert.equal(res.headers.get('location'), '/#');
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(res.body, null);
  const issuedCookies = res.headers.get('set-cookie');
  assert.ok(issuedCookies.every((value) => /HttpOnly; SameSite=Lax; Secure/.test(value)));
  assert.ok(issuedCookies.some((value) => /^__Host-boi_google=;.*Max-Age=0$/.test(value)));
  assert.equal(calls.length, 2);
  const session = response();
  await route(request({}, { method: 'GET', cookie: cookies(res) }), session);
  assert.deepEqual(session.body.user, { id: member.id, email: member.email, role: 'viewer' });
});

test('a code from another PKCE transaction and provider failures never fall back to supplied tokens', async () => {
  globalThis.fetch = async () => json({ external: { google: true } });
  const flow = await start();
  for (const status of [400, 503]) {
    let calls = 0;
    globalThis.fetch = async (url, init) => {
      calls++;
      assert.equal(String(url), 'https://auth.example.test/auth/v1/token?grant_type=pkce');
      assert.equal(JSON.parse(init.body).auth_code, 'other-browser-code');
      return json({ error: 'bad_code_verifier' }, status);
    };
    const res = await callback(flow, 'other-browser-code', {
      query: { ...flow.query, code: 'other-browser-code', access_token: 'attacker-access', refresh_token: 'attacker-refresh', next: 'https://attacker.example' },
    });
    assertNoSession(res);
    assert.equal(calls, 1);
    assert.match(res.headers.get('set-cookie')[0], /Max-Age=0$/);
  }
});

test('unconfirmed users, missing emails, and non-Google identities are rejected and the temporary provider session is revoked', async () => {
  for (const identity of [
    { ...member, email_confirmed_at: null },
    { ...member, email: undefined },
    { ...member, identities: [{ provider: 'email' }] },
  ]) {
    globalThis.fetch = async () => json({ external: { google: true } });
    const flow = await start();
    let revoked = false;
    globalThis.fetch = async (url, init) => {
      if (String(url).includes('/token?grant_type=pkce')) return json({ access_token: 'temporary', refresh_token: 'temporary-refresh' });
      if (String(url).endsWith('/user')) return json(identity);
      assert.equal(String(url), 'https://auth.example.test/auth/v1/logout');
      assert.equal(init.headers.Authorization, 'Bearer temporary');
      revoked = true;
      return new Response(null, { status: 204 });
    };
    assertNoSession(await callback(flow));
    assert.equal(revoked, true);
  }
});

test('provider cancellation and malformed codes consume a valid transaction without exchanging tokens', async () => {
  globalThis.fetch = async () => json({ external: { google: true } });
  const flow = await start();
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw new Error('No exchange allowed'); };
  for (const query of [
    { ...flow.query, error: 'access_denied' },
    { ...flow.query },
    { ...flow.query, code: ['one', 'two'] },
  ]) {
    const res = await callback(flow, '', { query });
    assertNoSession(res);
    assert.match(res.headers.get('set-cookie')[0], /Max-Age=0$/);
  }
  assert.equal(calls, 0);
});

test('consumed and replaced browser transactions cannot be replayed or cross-completed', async () => {
  globalThis.fetch = async () => json({ external: { google: true } });
  const older = await start();
  const newer = await start();
  let exchanges = 0;
  globalThis.fetch = async (url) => {
    if (String(url).includes('/token?grant_type=pkce')) {
      exchanges++;
      return exchanges === 1
        ? json({ access_token: 'issued-once', refresh_token: 'refresh-once' })
        : json({ error: 'flow_state_not_found' }, 400);
    }
    return json(member);
  };
  assertNoSession(await callback(older, 'valid-code', { cookie: newer.cookie }));
  assert.equal(exchanges, 0);
  const completed = await callback(newer);
  assert.equal(completed.headers.get('location'), '/#');
  assertNoSession(await callback(newer, 'valid-code', { cookie: cookies(completed) }));
  assert.equal(exchanges, 1);
  assertNoSession(await callback(newer));
  assert.equal(exchanges, 2);
});

test('password login and sign-out invalidate pending Google transactions', async () => {
  for (const action of ['login', 'logout']) {
    globalThis.fetch = async () => json({ external: { google: true } });
    const flow = await start();
    globalThis.fetch = async (url) => {
      assert.ok(String(url).includes('/token?grant_type=password') || String(url).endsWith('/logout'));
      return json({ access_token: 'password-access', refresh_token: 'password-refresh' });
    };
    const res = response();
    await route(request({ action, email: member.email, password: 'valid-test-password' }, { cookie: flow.cookie }), res);
    assert.equal(res.statusCode, 200);
    assert.ok(res.headers.get('set-cookie').some((value) => /^__Host-boi_google=;.*Max-Age=0$/.test(value)));
    assertNoSession(await callback(flow, 'valid-code', { cookie: cookies(res) }));
  }
});
