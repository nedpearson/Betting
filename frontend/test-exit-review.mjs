import test from 'node:test';
import assert from 'node:assert/strict';
import { MODEL } from './api/_astra.mjs';
import { exitInput, exitReview, reviewExits } from './api/_exit_review.mjs';

const positions = [
  { ticker: 'KXHIGHDEN-28FEB29-B-2.5', side: 'NO', win: 0.4824996, netBid: 0.4825 },
  { ticker: 'KXHIGHMIA-28FEB29-T80', side: 'YES', win: 0.73, netBid: 0.71 },
  { ticker: 'KXHIGHAUS-28FEB29-T60', side: 'NO', win: 0, netBid: null },
  { ticker: 'KXHIGHNY-28FEB29-B41.5', side: 'YES', win: 0.35, netBid: 0.35 },
];
const reviews = [
  { index: 0, action: 'SELL', why: 'The after-fee bid for NO is higher than the expected settlement value.' },
  { index: 1, action: 'HOLD', why: 'Expected settlement value for YES exceeds the current net bid.' },
  { index: 2, action: 'HOLD', why: 'Current bids cannot cover the full NO position.' },
  { index: 3, action: 'HOLD', why: 'The estimated values are equal after fees.' },
];
const host = 'betting.bridgebox.ai';
const headers = { host, origin: 'https://' + host };
const env = { BOI_AI_REVIEW_ENABLED: 'true', OPENAI_API_KEY: 'test-only' };
async function run(change = {}, config = env) {
  const res = {
    setHeader(k, v) { assert.equal(k, 'Cache-Control'); assert.equal(v, 'private, no-store'); },
    status(n) { this.code = n; return this; },
    json(body) { this.body = body; },
  };
  await exitReview({ method: 'POST', headers, body: { positions }, ...change }, res, config);
  return res;
}
const answer = rows => Response.json({ status: 'completed', output: [
  { content: [{ type: 'output_text', text: JSON.stringify({ reviews: rows }) }] },
] });

test('exit input excludes all unapproved fields and rejects invalid daily highs or ambiguous values', () => {
  const batch = Array.from({ length: 13 }, (_, i) => ({ ...positions[0], ticker: 'KXHIGHCHI-28JAN04-T' + i }));
  assert.equal(exitInput({ positions: batch.slice(0, 12) }).positions.length, 12);
  for (const invalid of [null, {}, { positions, account: {} }, { positions: [] }, { positions: batch },
    { positions: [positions[0], positions[0]] }]) assert.equal(exitInput(invalid), null);
  for (const patch of [{ contracts: 2 }, { pnl: 1 }, { station: 'raw' }, { token: 'secret' },
    { ticker: 'KXBTC-28FEB29-T50' }, { ticker: 'KXHIGHCHI-27FEB29-T50' }, { ticker: 'KXHIGHNY-28MAR02-T45\nextra' },
    { side: 'buy' }, { win: -1 }, { win: '0.3' }, { win: Infinity }, { netBid: NaN }, { netBid: undefined },
    { netBid: 1.1 }]) assert.equal(exitInput({ positions: [{ ...positions[0], ...patch }] }), null);
});

test('exit review requires enabled same-origin POST and validates before any paid call', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw Error(); });
  assert.equal((await run({}, {})).code, 503);
  assert.equal((await run({ method: 'GET' })).code, 405);
  assert.equal((await run({ headers: { host, origin: 'https://example.com' } })).code, 403);
  assert.equal((await run({ body: { positions, balance: 120 } })).code, 400);
  assert.equal(fetch.mock.callCount(), 0);
});

test('valid manual scans from a previously open tab cannot charge Astra during quarantine', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => answer(reviews));
  const result = await run({ headers: { ...headers, cookie: 'private-cookie' } });
  assert.equal(result.code, 409);
  assert.equal(result.body.code, 'research_only');
  assert.equal(result.body.reviews, undefined);
  assert.equal((await run({ body: { positions, modelValidated: true } })).code, 400);
  assert.equal(fetch.mock.callCount(), 0);
});

test('scheduled Astra review receives four fields only, one request and no tools, then maps the correct side and index', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => answer([...reviews].reverse()));
  const result = await reviewExits({ positions }, env.OPENAI_API_KEY);
  assert.deepEqual(result, { model: MODEL, reviews });
  assert.equal(fetch.mock.callCount(), 1);
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.equal(url, 'https://api.openai.com/v1/responses');
  const payload = JSON.parse(options.body);
  assert.equal(payload.store, false);
  assert.equal(payload.tools, undefined);
  assert.equal(payload.text.format.strict, true);
  assert.deepEqual(JSON.parse(payload.input), { positions });
  assert.doesNotMatch(options.body, /private-cookie|test-only/);
});

test('rejects partial, duplicate or contrary decisions and never forwards unverified language or provider text', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw Error(); });
  for (const rows of [reviews.slice(1), [reviews[0], ...reviews.slice(0, 3)],
    ...reviews.map((_, i) => reviews.map((row, j) => i === j ? { ...row, action: i ? 'SELL' : 'HOLD' } : row))]) {
    fetch.mock.mockImplementation(async () => answer(rows));
    const result = await reviewExits({ positions }, env.OPENAI_API_KEY);
    assert.equal(result.code, 'invalid_output');
    assert.equal(result.reviews, undefined);
  }
  fetch.mock.mockImplementation(async () => answer(reviews.map((r, i) => ({ ...r,
    why: i === 0 ? 'Guaranteed $100 payout.' : 'The net bid for NO exceeds expected settlement value.' }))));
  const body = await reviewExits({ positions }, env.OPENAI_API_KEY);
  assert.equal(body.reviews[0].why, 'The net bid exceeds expected settlement value for NO.');
  assert.equal(body.reviews[1].why, 'Expected settlement value for YES exceeds the net bid.');
  fetch.mock.mockImplementation(async () => Response.json({ error: { message: 'private failure' } }, { status: 401 }));
  const failed = await reviewExits({ positions }, env.OPENAI_API_KEY);
  assert.equal(failed.code, 'credential_rejected');
  assert.doesNotMatch(JSON.stringify(failed), /private failure/);
});
