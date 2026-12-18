import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Journal, iso, slots, minute, stop } from './scripts/forward-journal.mjs';
import { winnerStart } from './scripts/winner-paper.mjs';
import { notifyTrades, publish, reportStore, runAlerts } from './scripts/paper-alerts.mjs';

const topic = 'fixture0'.repeat(4);
const initial = JSON.parse(readFileSync('scripts/sample/forward-first.json', 'utf8'));
const btc = slots.filter(s => s.domain === 'btc' && s.at >= winnerStart);
const label = { outcome: 0, settledAt: btc[0].close };

function locks() {
  const journal = new Journal();
  journal.lock(slots[0], initial.row, journal.evaluate(slots[0], initial.row), null, Date.parse(initial.recordedAt));
  const s = btc[0], row = { ...structuredClone(initial.row), asOf: iso(s.at), close: s.close };
  for (const range of row.ranges.slice(1)) Object.assign(range, { bid: 0.2, ask: 0.3 });
  const trade = journal.lock(s, row, journal.evaluate(s, row), null, s.at);
  assert.equal(trade.sides.winner, 'no');
  return { journal, trade };
}

function fixture() {
  const { journal, trade } = locks();
  const daily = { text: '', async append(next) { this.text = next; } };
  const receipts = { ...daily };
  const store = {
    file: async name => ({ 'daily.jsonl': daily, 'receipts.jsonl': receipts })[name],
    journal: async () => journal.records.map(r => JSON.stringify(r) + '\n').join(''),
  };
  const keys = () => receipts.text.trim().split('\n').filter(Boolean).map(s => JSON.parse(s).key);
  return { journal, trade, store, daily, receipts, keys };
}

test('ntfy requires a valid topic and matching acknowledgment. Transport errors hide the topic', async () => {
  const msg = { title: 'Pricing', message: 'Paper only' };
  const calls = [];
  const send = async (url, init) => {
    calls.push({ url, init });
    return Response.json({ event: 'message', topic, id: 'accepted' });
  };
  await assert.rejects(publish('https://example.invalid/' + topic, msg, send));
  assert.equal(calls.length, 0);
  await publish(topic, msg, send);
  const [{ url, init }] = calls;
  assert.equal(url, 'https://ntfy.sh/');
  assert.equal(init.method, 'POST');
  assert.equal(init.redirect, 'error');
  assert.equal(init.credentials, 'omit');
  assert.ok(!JSON.stringify(init.headers).includes(topic));
  assert.equal(JSON.parse(init.body).topic, topic);
  for (const fail of [
    async () => { throw Error(topic); },
    async () => Response.json({ event: 'message', topic: 'wrong', id: 'wrong' }),
    async () => Response.json({ event: 'message', topic }),
    async () => new Response(topic, { status: 429 }),
  ]) {
    await assert.rejects(publish(topic, msg, fail), err => !err.message.includes(topic));
  }
});

test('report store uses fixed GitHub destinations, never edits the forecast journal or closed history', async () => {
  const calls = [];
  const store = reportStore('fixture-token', async (url, init) => {
    calls.push([url, init]);
    return new Response('{"day":1}\n');
  });
  await store.journal();
  for (const bad of ['records.jsonl', '../orders', 'https://example.invalid/']) {
    await assert.rejects(store.file(bad));
  }
  const daily = await store.file('daily.jsonl');
  await assert.rejects(daily.append('{"day":2}\n'));
  await daily.append(daily.text);
  await daily.append(daily.text + '{"day":2}\n');
  const base = 'https://api.github.com/repos/nedpearson/Betting/contents/forward/';
  assert.deepEqual(calls.map(([url, init]) => [url, init.method ?? 'GET']), [
    [base + 'records.jsonl?ref=research-results', 'GET'],
    [base + 'daily.jsonl?ref=paper-reports', 'GET'],
    [base + 'daily.jsonl', 'PUT'],
  ]);
  assert.ok(calls.every(([, init]) => init.redirect === 'error'));
  const update = JSON.parse(calls.at(-1)[1].body);
  assert.equal(update.branch, 'paper-reports');
  assert.equal(Buffer.from(update.content, 'base64').toString(), '{"day":1}\n{"day":2}\n');
  assert.match(update.sha, /^[0-9a-f]{40}$/);
});

test('without a topic the daily ledger still closes, with no push or settlement requests', async () => {
  const { journal, store, daily, receipts } = fixture();
  const now = winnerStart + 86_400_000;
  journal.append({ type: 'missed', id: btc[1].id }, now);
  const args = { store, now: () => now, push: assert.fail, settle: assert.fail };
  await runAlerts(args);
  assert.equal(JSON.parse(daily.text).daily.combined.pending, 1);
  assert.equal(receipts.text, '');
  await assert.rejects(runAlerts({ ...args, test: true }), /PAPER_NTFY_TOPIC/);
});

test('ignore pre-launch forecasts, missed slots and skips, then alert once before close and once on verification', async () => {
  const { journal, trade } = locks();
  const s = btc[1], row = { ...initial.row, asOf: iso(s.at), close: s.close };
  const decision = journal.evaluate(s, row);
  assert.equal(decision.sides.winner, null);
  const skipped = journal.lock(s, row, decision, null, s.at);
  journal.append({ type: 'missed', id: btc[2].id }, btc[2].deadline);
  const sent = new Set(), alerts = [];
  const opts = { sent, deliver: async (key, payload) => { alerts.push([key, payload]); return true; } };
  const before = { ...opts, now: () => winnerStart, settle: assert.fail };
  const waiting = await notifyTrades(journal, before);
  assert.equal(waiting.wake, Date.parse(trade.row.close));
  await notifyTrades(journal, before);
  assert.deepEqual([...sent], ['entry-' + trade.digest]);
  assert.match(alerts[0][1].message, /pending/);
  const now = btc[2].deadline + minute;
  const due = { ...opts, now: () => now };
  await notifyTrades(journal, { ...due, settle: async () => { throw Error('Public feed unavailable'); } });
  assert.equal(alerts.length, 1);
  await notifyTrades(journal, { ...due, settle: async e => e === trade ? label : null });
  assert.equal(alerts[1][0], 'result-' + trade.digest);
  assert.match(alerts[1][1].message, /Settled NO/);
  journal.resolve(trade, label, now);
  journal.resolve(skipped, { outcome: 1, settledAt: s.close }, now);
  await notifyTrades(journal, { ...due, settle: assert.fail });
  assert.equal(alerts.length, 2);
});

test('only accepted pushes get receipts. Restart retries a failed result without repeating the entry', async () => {
  const { journal, trade, store, receipts, keys } = fixture();
  let time = Date.parse(btc[0].close);
  journal.resolve(trade, label, time);
  const opts = { store, topic, now: () => time, wait: async ms => { time += ms; }, settle: assert.fail };
  const calls = [];
  const push = async (_, payload) => {
    calls.push(payload);
    if (payload.title.includes('paper result')) throw Error('Unavailable');
  };
  await assert.rejects(runAlerts({ ...opts, push }), /pending/);
  assert.deepEqual(keys(), ['setup', 'entry-' + trade.digest]);
  assert.equal(calls.filter(x => x.title.includes('paper entry')).length, 1);
  const accepted = [];
  await runAlerts({ ...opts, push: async (_, payload) => accepted.push(payload) });
  assert.equal(accepted.length, 1);
  assert.match(accepted[0].title, /paper result/);
  assert.deepEqual(keys(), ['setup', 'entry-' + trade.digest, 'result-' + trade.digest]);
  assert.ok(!receipts.text.includes(topic));
  await runAlerts({ ...opts, push: assert.fail });
});

test('the final pass delivers outstanding verified journal results without requesting further exchange data', async () => {
  const { journal, trade, store, daily, keys } = fixture();
  const payloads = [];
  const push = async (_, payload) => payloads.push(payload);
  await runAlerts({ store, topic, now: () => winnerStart, duration: 0, push, settle: assert.fail });
  assert.deepEqual(keys(), ['setup', 'entry-' + trade.digest]);
  journal.resolve(trade, label, stop - 1);
  await runAlerts({ store, topic, now: () => stop, push, settle: assert.fail });
  assert.deepEqual(keys(), ['setup', 'entry-' + trade.digest, 'result-' + trade.digest]);
  assert.equal(payloads.length, 3);
  assert.match(payloads.at(-1).message, /Settled NO/);
  const closing = JSON.parse(daily.text.trim().split('\n').at(-1));
  assert.equal(closing.end, iso(stop));
  assert.equal(closing.daily.btc.settled, 1);
});

test('a lost write response is reconciled without repeating the write', async () => {
  let updates = 0, contents = '';
  const store = reportStore('fixture-token', async (_, init) => {
    if (init.method === 'PUT') {
      updates++;
      contents = Buffer.from(JSON.parse(init.body).content, 'base64').toString();
      throw Error('Response lost after write');
    }
    return new Response(contents);
  });
  const file = await store.file('receipts.jsonl');
  await file.append('{"key":"setup"}\n');
  await file.append(file.text);
  assert.equal(updates, 1);
  assert.equal(contents, file.text);
});

test('a new lock during an active watch is sent without waiting for another job', async () => {
  const { journal, store } = fixture();
  let clock = winnerStart;
  const calls = [];
  const slot = btc[1], row = { ...structuredClone(initial.row), asOf: iso(slot.at), close: slot.close };
  for (const r of row.ranges.slice(1)) Object.assign(r, { bid: 0.2, ask: 0.3 });
  const wait = async () => {
    clock = slot.at;
    journal.lock(slot, row, journal.evaluate(slot, row), null, clock);
  };
  await runAlerts({ store, topic, now: () => clock, duration: 60 * minute, wait, settle: async () => null,
    push: async (_, payload) => calls.push(payload.title) });
  assert.equal(calls.filter(t => t.includes('paper entry')).length, 2);
});

test('a pasted ntfy topic can have surrounding whitespace or its exact subscription prefix', async () => {
  const input = { title: 'Test', message: 'Test' };
  const send = async (url, init) => {
    assert.equal(url, 'https://ntfy.sh/');
    assert.equal(JSON.parse(init.body).topic, topic);
    return Response.json({ id: 'receipt', event: 'message', topic });
  };
  for (const value of [' ' + topic + '\r\n', 'https://ntfy.sh/' + topic, topic]) {
    await publish(value, input, send);
  }
  for (const invalid of ['https://ntfy.sh.example.org/' + topic, topic + '?arg=1', topic + '/json',
    'short', ' ', topic + '\nother', 'https://ntfy.sh/' + topic + '/other']) {
    await assert.rejects(publish(invalid, input, assert.fail), /configuration error/);
  }
});

test('setup exposes safe failure categories only and never records unconfirmed pushes', async () => {
  const { store, keys } = fixture();
  for (const [transport, expected] of [
    [async () => Response.json({ code: 42908, error: topic }, { status: 429 }), /HTTP 429 \(message quota reached\)/],
    [async () => Response.json({ code: topic, error: topic }, { status: 403 }), /HTTP 403$/],
    [async () => { throw new Error(topic, { cause: { code: topic } }); }, /transport failure/],
    [async () => new Response(topic), /unreadable/],
    [async () => Response.json({ event: 'message', id: topic, topic: 'other' }), /did not match/],
  ]) {
    const push = (name, data) => publish(name, data, transport);
    await assert.rejects(runAlerts({ store, topic, test: true, now: () => winnerStart, push }), err => {
      assert.match(err.message, expected);
      assert.ok(!err.stack.includes(topic));
      return true;
    });
    assert.deepEqual(keys(), []);
  }
});

test('dashboard tokens survive copying without accepting another host, a list or an unsafe short topic', async () => {
  const token = '0123456789abcdef'.repeat(2) + '12345678';
  const input = { title: 'Test', message: 'Test' };
  const posted = [];
  const send = async (url, init) => {
    posted.push([url, JSON.parse(init.body).topic]);
    return Response.json({ id: 'accepted', event: 'message', topic: token });
  };
  const copies = ['ntfy.sh/' + token, 'https://ntfy.sh/' + token + '/', 'PAPER_NTFY_TOPIC="' + token + '"',
    '“' + token + '”', token.slice(0, 20) + '\u200b\r\n' + token.slice(20)];
  for (const value of copies) await publish(value, input, send);
  assert.deepEqual(posted, copies.map(() => ['https://ntfy.sh/', token]));
  for (const [value, reason] of [
    ['short', 'too short'], [token + '\n' + token, 'too long'],
    ['https://example.org/' + token, 'unexpected characters'],
    [token + '?' , 'unexpected characters'], [token + '/json', 'unexpected characters'],
    ['"'+ token + "'", 'unexpected characters'], ['PAPER_NTFY_TOPIC', 'too short'],
  ]) {
    await assert.rejects(publish(value, input, send), e => e.message.includes(reason) && !e.stack.includes(token));
  }
  assert.equal(posted.length, copies.length);
});
