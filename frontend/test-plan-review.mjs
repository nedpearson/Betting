import test from 'node:test';
import assert from 'node:assert/strict';
import { MODEL } from './api/_astra.mjs';
import { reviewPlan } from './api/_exit_review.mjs';

const key = 'fake-key';
const positions = [
  { ticker: 'KXHIGHDEN-28FEB29-B-2.5', side: 'NO', win: .4874999, netBid: .4875 },
  { ticker: 'KXHIGHDEN-28MAR01-T-8', side: 'NO', win: .3, netBid: null },
  { ticker: 'KXHIGHNY-28FEB29-T50', side: 'YES', win: .7, netBid: .7 },
  { ticker: 'KXHIGHDEN-28FEB29-B1.5', side: 'NO', win: .6, netBid: .45 },
  { ticker: 'KXHIGHNY-28FEB29-B47.5', side: 'NO', win: .4, netBid: .5 },
  { ticker: 'KXHIGHCHI-28FEB29-B15.5', side: 'YES', win: .4, netBid: .5 },
];
const reviews = [
  { index: 0, action: 'SELL', rule: 'MATCH_NO', why: 'The net bid exceeds expected settlement value for NO.' },
  { index: 1, action: 'HOLD', rule: 'VALUE', why: 'Current bids cannot cover the full NO position.' },
  { index: 2, action: 'HOLD', rule: 'WAIT', why: 'The estimated values are equal after fees.' },
  { index: 3, action: 'HOLD', rule: 'MATCH_NO', why: 'Expected settlement value for NO exceeds the net bid.' },
  { index: 4, action: 'SELL', rule: 'WAIT', why: 'The net bid exceeds expected settlement value for NO.' },
  { index: 5, action: 'SELL', rule: 'VALUE', why: 'The net bid exceeds expected settlement value for YES.' },
];
const answer = rows => Response.json({ status: 'completed', output: [
  { content: [{ type: 'output_text', text: JSON.stringify({ reviews: rows }) }] },
] });

test('one Astra request compares full exits and groups same-day NO tickers, including negative strikes', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => answer([...reviews].reverse()));
  assert.deepEqual(await reviewPlan({ positions }, key), { model: MODEL, reviews });
  assert.equal(fetch.mock.callCount(), 1);
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.equal(url, 'https://api.openai.com/v1/responses');
  const payload = JSON.parse(options.body);
  assert.deepEqual(JSON.parse(payload.input), { positions });
  assert.equal(payload.store, false);
  assert.equal(payload.tools, undefined);
  assert.doesNotMatch(options.body, /fake-key/);
  assert.equal(payload.text.format.strict, true);
  const row = payload.text.format.schema.properties.reviews.items;
  assert.equal(row.additionalProperties, false);
  assert.deepEqual(row.required, ['index', 'action', 'why', 'rule']);
  assert.deepEqual(row.properties.rule.enum, ['MATCH_NO', 'VALUE', 'WAIT']);
});

test('no call for private fields, ambiguity, invalid input or missing key', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw Error(); });
  for (const extra of [{ contracts: 1 }, { cost: 1 }, { balance: 2 }, { pnl: 3 }, { depth: [] }, { prices: [] },
    { win: null }, { netBid: 2 }, { ticker: 'KXHIGHDEN-27FEB29-B-2.5' }]) {
    const result = await reviewPlan({ positions: [{ ...positions[0], ...extra }] }, key);
    assert.equal(result.code, 'invalid_input');
  }
  for (const body of [{ positions, quantity: 2 }, { positions: [positions[0], positions[0]] }, { positions: [] }])
    assert.equal((await reviewPlan(body, key)).code, 'invalid_input');
  assert.equal((await reviewPlan({ positions }, ' ')).code, 'unconfigured');
  assert.equal(fetch.mock.callCount(), 0);
});

test('reject incorrect rules, unapproved fields, duplicate indexes, partial batches and wrong actions', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw Error(); });
  const patch = (index, change) => reviews.map((row, i) => index === i ? { ...row, ...change } : row);
  for (const rows of [reviews.slice(1), patch(0, { index: 3 }), patch(0, { rule: 'VALUE' }),
    patch(1, { rule: 'MATCH_NO' }), patch(2, { rule: 'VALUE' }), patch(3, { rule: 'WAIT' }),
    patch(0, { rule: undefined }), patch(0, { quantity: 2 }), patch(0, { action: 'HOLD' }),
    patch(1, { action: 'SELL' }), patch(2, { action: 'SELL' }), patch(4, { why: '' })]) {
    fetch.mock.mockImplementation(async () => answer(rows));
    const result = await reviewPlan({ positions }, key);
    assert.equal(result.code, 'invalid_output');
    assert.equal(result.reviews, undefined);
  }
});

test('never return unverified prose or retry a failed paid request', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => answer(
    reviews.map(row => ({ ...row, why: 'Guaranteed. Buy 100 more.' }))));
  assert.deepEqual(await reviewPlan({ positions }, key), { model: MODEL, reviews });
  fetch.mock.mockImplementation(async () => Response.json({ error: { message: 'private error' } }, { status: 503 }));
  const failure = await reviewPlan({ positions }, key);
  assert.equal(failure.code, 'provider_unavailable');
  assert.doesNotMatch(JSON.stringify(failure), /private error/);
  assert.equal(fetch.mock.callCount(), 2);
});
