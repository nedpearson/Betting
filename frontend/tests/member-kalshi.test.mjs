import { fileURLToPath } from 'node:url';
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { build } from 'esbuild';

const backup = {
  BOI_AUTH_URL: process.env.BOI_AUTH_URL,
  BOI_AUTH_PUBLISHABLE_KEY: process.env.BOI_AUTH_PUBLISHABLE_KEY,
  BOI_OWNER_USER_ID: process.env.BOI_OWNER_USER_ID,
  BOI_KALSHI_ENCRYPTION_KEY: process.env.BOI_KALSHI_ENCRYPTION_KEY,
  KALSHI_KEY_ID: process.env.KALSHI_KEY_ID,
  KALSHI_PRIVATE_KEY: process.env.KALSHI_PRIVATE_KEY,
};
const oldFetch = globalThis.fetch;
const keyPair = crypto.generateKeyPairSync('ed25519');
const pem = keyPair.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString();
let savedMemberRecord = null;
let exchangeCalls = [];
const standardBalance = { balance_dollars: '91.2500', portfolio_value_dollars: '8.7500', updated_ts: 1797290000 };
const standardPositions = { market_positions: [{ ticker: 'KXTEST-ABC', position_fp: '3.00', market_exposure_dollars: '1.5000', realized_pnl_dollars: '0.2500', fees_paid_dollars: '0.0200' }], cursor: '' };
let balanceFixture = standardBalance;
let positionsFixture = standardPositions;

before(() => {
  process.env.BOI_AUTH_URL = 'https://auth.example.test';
  process.env.BOI_AUTH_PUBLISHABLE_KEY = 'sb_publishable_for_test';
  process.env.BOI_OWNER_USER_ID = 'owner-uuid';
  process.env.BOI_KALSHI_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
  process.env.KALSHI_KEY_ID = 'OWNER-KEY-ID';
  process.env.KALSHI_PRIVATE_KEY = pem;
  globalThis.fetch = async (input, options = {}) => {
    const url = String(input);
    if (url.endsWith('/auth/v1/user')) {
      return new Response(JSON.stringify({
        id: 'viewer-uuid', email: 'viewer@test.example', email_confirmed_at: '2026-12-01T00:00:00Z',
      }), { status: 200 });
    }
    if (url.includes('/rest/v1/member_kalshi_connections')) {
      assert.equal(options.headers.Authorization, 'Bearer test-token');
      if (options.method !== 'POST') assert.match(url, /user_id=eq.viewer-uuid/);
      if (options.method === 'POST') {
        savedMemberRecord = JSON.parse(options.body);
        return new Response(null, { status: 201 });
      }
      if (options.method === 'DELETE') {
        savedMemberRecord = null;
        return new Response(null, { status: 204 });
      }
      return new Response(JSON.stringify(savedMemberRecord ? [savedMemberRecord] : []), { status: 200 });
    }
    if (url.includes('/trade-api/v2/portfolio/')) {
      exchangeCalls.push({ url, key: options.headers['KALSHI-ACCESS-KEY'] });
      assert.equal(options.headers['KALSHI-ACCESS-KEY'], 'VIEWER-KEY-ID');
      assert.ok(options.headers['KALSHI-ACCESS-SIGNATURE'].length > 30);
      if (url.endsWith('/balance')) {
        return new Response(JSON.stringify(balanceFixture), { status: 200 });
      }
      if (url.includes('/positions')) {
        return new Response(JSON.stringify(positionsFixture), { status: 200 });
      }
    }
    throw new Error('Unexpected request: ' + url);
  };
});

after(() => {
  globalThis.fetch = oldFetch;
  for (const [k, v] of Object.entries(backup)) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

const bundled = await build({
  entryPoints: [fileURLToPath(new URL('../api/auth.ts', import.meta.url))],
  bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
});
const auth = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'));

function response() {
  const headers = new Map();
  return {
    statusCode: 200,
    payload: null,
    setHeader(k, v) { headers.set(k.toLowerCase(), v); return this; },
    status(code) { this.statusCode = code; return this; },
    json(o) { this.payload = o; return this; },
  };
}
async function call(method, body, scope) {
  const res = response();
  await auth.default({
    method,
    headers: { host: 'betting.bridgebox.ai', origin: 'https://betting.bridgebox.ai', cookie: 'boi_access=test-token' },
    query: { resource: 'kalshi', ...(scope ? { scope } : {}) },
    body,
  }, res);
  return res;
}

test('unlinked member never inherits shared owner exchange credentials', async () => {
  savedMemberRecord = null;
  exchangeCalls = [];
  const result = await call('GET');
  assert.equal(result.statusCode, 200);
  assert.equal(result.payload.connected, false);
  assert.equal(exchangeCalls.length, 0);
});

test('member links own key; only authenticated user ID is written and PEM is encrypted', async () => {
  const res = await call('POST', { user_id: 'owner-uuid', key_id: 'VIEWER-KEY-ID', private_key: pem });
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.connected, true);
  assert.equal(savedMemberRecord.user_id, 'viewer-uuid');
  assert.equal(savedMemberRecord.key_id, 'VIEWER-KEY-ID');
  assert.ok(savedMemberRecord.encrypted_key);
  assert.notEqual(savedMemberRecord.encrypted_key, pem);
  assert.equal(savedMemberRecord.tag.length > 10, true);
  assert.ok(!JSON.stringify(res.payload).includes('BEGIN PRIVATE KEY'));
});

test("member can view verified own balances and positions without owner's records", async () => {
  const res = await call('GET', undefined, 'portfolio');
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.status, 'verified_live');
  assert.equal(res.payload.available_cash, '91.2500');
  assert.equal(res.payload.total_equity, '100.0000');
  assert.equal(res.payload.positions[0].ticker, 'KXTEST-ABC');
  assert.equal(res.payload.read_only, true);
  assert.ok(exchangeCalls.length >= 3);
  assert.ok(exchangeCalls.every(c => c.key === 'VIEWER-KEY-ID'));
  assert.ok(!JSON.stringify(res.payload).includes('encrypted_key'));
});

test('personal NO holdings preserve subcent money and use a positive contract quantity', async () => {
  balanceFixture = { balance_dollars: '0.0001', portfolio_value_dollars: '1.2345' };
  positionsFixture = { market_positions: [{ ticker: 'KXTEST-NO', position_fp: '-2.50', market_exposure_dollars: '0.3750', realized_pnl_dollars: '-0.0025', fees_paid_dollars: '0.0001' }], cursor: '' };
  try {
    const res = await call('GET', undefined, 'portfolio');
    assert.equal(res.statusCode, 200);
    assert.equal(res.payload.available_cash, '0.0001');
    assert.equal(res.payload.total_equity, '1.2346');
    const position = res.payload.positions[0];
    assert.equal(position.side, 'NO');
    assert.equal(position.contracts, '2.50');
    assert.equal(position.exposure_dollars, '0.3750');
    assert.equal(position.realized_pnl_dollars, '-0.0025');
    assert.equal(position.fees_paid_dollars, '0.0001');
    assert.ok(exchangeCalls.every(c => c.key === 'VIEWER-KEY-ID'));
  } finally { balanceFixture = standardBalance; positionsFixture = standardPositions; }
});

test('personal positions with missing, blank or invalid quantities and amounts stay unavailable', async () => {
  positionsFixture = { market_positions: [undefined, null, '', ' ', 'NaN', 'Infinity', '3broken'].map((quantity, index) => ({ ticker: 'UNKNOWN-' + index, position_fp: quantity, market_exposure_dollars: '', realized_pnl_dollars: 'NaN', fees_paid_dollars: ' ' })), cursor: '' };
  try {
    const res = await call('GET', undefined, 'portfolio');
    assert.equal(res.statusCode, 200);
    assert.equal(res.payload.positions_complete, false);
    for (const position of res.payload.positions) {
      assert.equal(position.side, null);
      assert.equal(position.contracts, null);
      assert.equal(position.exposure_dollars, null);
      assert.equal(position.realized_pnl_dollars, null);
      assert.equal(position.fees_paid_dollars, null);
    }
  } finally { positionsFixture = standardPositions; }
});

test('invalid personal balance cannot fall back to a stale legacy number while real zero remains valid', async () => {
  try {
    for (const bad of ['', ' ', 'NaN', 'Infinity', '3broken']) {
      balanceFixture = { balance_dollars: bad, balance: 999999, portfolio_value_dollars: '1.00' };
      const res = await call('GET', undefined, 'portfolio');
      assert.equal(res.statusCode, 502, bad);
      assert.equal(res.payload.available_cash, undefined);
    }
    balanceFixture = { balance_dollars: '0.0000', portfolio_value_dollars: '0.0000' };
    const zero = await call('GET', undefined, 'portfolio');
    assert.equal(zero.statusCode, 200);
    assert.equal(zero.payload.available_cash, '0.0000');
    assert.equal(zero.payload.total_equity, '0.0000');
  } finally { balanceFixture = standardBalance; }
});

test('members may unlink only their own key via RLS-filtered delete', async () => {
  const res = await call('DELETE');
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.connected, false);
  assert.equal(savedMemberRecord, null);
});

test('invalid member PEM is rejected before storing or accessing Kalshi', async () => {
  exchangeCalls = [];
  const res = await call('POST', { key_id: 'VIEWER-KEY-ID', private_key: 'not a valid private key long enough to look plausible' });
  assert.equal(res.statusCode, 400);
  assert.equal(exchangeCalls.length, 0);
});
