// Separate from the collector. No order API, private portfolio or account access.
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { loadJournal } from './forward-test.mjs';
import { minute, stop, iso } from './forward-journal.mjs';
import { settleWeather } from './weather-forward.mjs';
import { settleBtc } from './btc-forward.mjs';
import { dailyRecords } from './paper-days.mjs';
import { paperMessage } from './paper-messages.mjs';

const repository = 'nedpearson/Betting';
const branch = 'paper-reports';
const click = 'https://betting.bridgebox.ai';
const setup = {
  title: 'Winner + value | Paper alerts ready',
  message: 'Bitcoin and weather entries and results will appear here. Test notification only. No orders were placed.',
};

// Do not put the topic in a URL, log, exception, receipt, or client-side code.
export async function publish(topic, { title, message }, send = fetch) {
  if (!/^[A-Za-z0-9_-]{32,64}$/.test(topic)) throw Error('Invalid PAPER_NTFY_TOPIC format');
  try {
    const res = await send('https://ntfy.sh/', {
      method: 'POST', redirect: 'error', credentials: 'omit',
      headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(10_000),
      body: JSON.stringify({ topic, title, message, click, priority: 4 }),
    });
    if (res.ok) {
      const ack = await res.json();
      if (ack.event === 'message' && ack.topic === topic && ack.id) return;
    }
  } catch { /* Never expose provider responses or request details in a public log. */ }
  throw Error('ntfy did not confirm delivery');
}

// Only fixed GitHub endpoints can receive the job token. Writes are restricted
// to two report files in an independent branch. The study journal stays read-only.
export function reportStore(token, send = fetch) {
  async function request(path, options = {}) {
    const response = await send('https://api.github.com/repos/' + repository + '/contents/forward/' + path, {
      redirect: 'error', signal: AbortSignal.timeout(15_000),
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github.raw+json',
        'Content-Type': 'application/json', 'User-Agent': 'paper-alerts' },
      ...options,
    });
    if (!response.ok) throw Error('GitHub report request failed ' + response.status);
    return response;
  }
  async function raw(path) {
    for (let attempt = 0; ; attempt++) {
      try { return await (await request(path)).text(); }
      catch (err) {
        if (attempt === 2) throw err;
        await sleep(1000 * 2 ** attempt);
      }
    }
  }
  return {
    journal: () => raw('records.jsonl?ref=research-results'),
    async file(name) {
      if (!['daily.jsonl', 'receipts.jsonl'].includes(name)) throw Error('Unknown report');
      let content = await raw(name + '?ref=' + branch);
      if (content && !content.endsWith('\n')) throw Error('Truncated report');
      return {
        get text() { return content; },
        async append(next) {
          if (next === content) return;
          if (!next.startsWith(content) || !next.endsWith('\n')) throw Error('Refused to rewrite a closed record');
          const sha = createHash('sha1').update('blob ' + Buffer.byteLength(content) + '\0' + content).digest('hex');
          for (let attempt = 0; ; attempt++) {
            try {
              await request(name, { method: 'PUT', body: JSON.stringify({ branch, sha,
                message: 'Append paper ' + name.split('.')[0] + ' records',
                content: Buffer.from(next).toString('base64') }) });
              break;
            } catch (err) {
              // If the response was lost, confirm the write before retrying.
              const latest = await raw(name + '?ref=' + branch);
              if (latest === next) break;
              if (latest !== content || attempt === 2) throw err;
              await sleep(1500 * 2 ** attempt);
            }
          }
          content = next;
        },
      };
    },
  };
}

async function verify(entry) {
  if (entry.row.features.city) return settleWeather(entry.row);
  const labels = await settleBtc(entry.row);
  return labels?.ranges.find(r => r.ticker === entry.ticker);
}

// Process all outstanding locks. A retry or a slower journal label uses the
// same receipt as a direct exchange confirmation for that precise forecast.
export async function notifyTrades(journal, { sent, deliver, settle = verify, now = Date.now }) {
  const toCheck = [];
  let failed = false, wake = Infinity;
  async function report(key, payload) {
    if (sent.has(key)) return true;
    if (!(await deliver(key, payload))) { failed = true; return false; }
    sent.add(key);
    return true;
  }
  for (const entry of journal.entries.values()) {
    if (entry.type !== 'forecast' || !['yes', 'no'].includes(entry.sides.winner)) continue;
    const resultId = 'result-' + entry.digest;
    if (sent.has(resultId)) continue;
    if (!await report('entry-' + entry.digest, paperMessage(entry))) continue;
    const label = journal.labels.get(entry.id);
    if (label) {
      await report(resultId, paperMessage(entry, label));
      continue;
    }
    const close = Date.parse(entry.row.close);
    if (close <= now()) toCheck.push(entry);
    else wake = Math.min(wake, close);
  }
  // Check in parallel so slow weather observations do not block BTC.
  const labels = await Promise.all(toCheck.map(entry => settle(entry).catch(() => null)));
  for (const [i, label] of labels.entries()) {
    const entry = toCheck[i];
    if (label) await report('result-' + entry.digest, paperMessage(entry, label));
    else wake = Math.min(wake, now() + (entry.row.features.city ? 45_000 : 15_000));
  }
  return { failed, wake };
}

export async function runAlerts({ store, topic, test = false, now = Date.now, wait = sleep,
  push = publish, settle = verify, duration = 57 * minute }) {
  const deadline = Math.min(now() + duration, stop);
  const retryAfter = new Map();
  const lookup = async entry => {
    if (now() >= stop || now() < (retryAfter.get(entry.digest) ?? 0)) return null;
    retryAfter.set(entry.digest, now() + (entry.row.features.city ? 45_000 : 15_000));
    return settle(entry);
  };
  const daily = await store.file('daily.jsonl');
  const receipts = await store.file('receipts.jsonl');
  const sent = new Set(receipts.text.trim().split('\n').filter(Boolean).map(s => JSON.parse(s).key));
  const deliver = async (key, payload) => {
    try { await push(topic, payload); }
    catch { return false; }
    await receipts.append(receipts.text + JSON.stringify({ key, acceptedAt: iso(now()) }) + '\n');
    return true;
  };
  let previous, journal, retries = 0, testing = test, closed = false;
  while (true) {
    const text = await store.journal();
    if (text !== previous || (!closed && now() >= stop)) {
      if (previous && !text.startsWith(previous)) throw Error('Journal is not append-only');
      journal = loadJournal(text, now());
      previous = text;
      // Use the latest recorded event as a watermark. Final shutdown
      // also covers the grace period, even when no outcomes were due.
      closed = now() >= stop;
      const through = closed ? stop : Date.parse(journal.records.at(-1).recordedAt);
      const days = dailyRecords(journal.records, through);
      await daily.append(days.map(row => JSON.stringify(row) + '\n').join(''));
    }
    if (!topic) {
      if (testing) throw Error('Set PAPER_NTFY_TOPIC in GitHub Actions first');
      console.log('Phone push waiting for PAPER_NTFY_TOPIC. Daily recording remains active.');
      return;
    }
    // On the final pass drain journal settlements without new exchange calls.
    if (now() >= stop && !sent.has('setup')) return;
    if (!sent.has('setup')) {
      if (!await deliver('setup', setup)) throw Error('ntfy setup not confirmed');
      sent.add('setup');
    } else if (testing) await push(topic, setup);
    testing = false;
    const { wake, failed } = await notifyTrades(journal, { sent, deliver, settle: lookup, now });
    if (failed && (++retries >= 3 || now() >= deadline)) throw Error('ntfy delivery pending. Next run will retry.');
    if (!failed) retries = 0;
    if (now() >= deadline || (!failed && wake > deadline)) break;
    // Re-read the journal while waiting for close so another city or hour
    // can alert even when a previous trade still awaits its settlement.
    await wait(Math.max(1_000, Math.min(15_000, deadline - now(), wake - now())));
  }
  console.log('Alert pass complete. Recorded acknowledgments', sent.size);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.env.GITHUB_REPOSITORY !== repository || process.env.GITHUB_REF !== 'refs/heads/main' ||
      !process.env.GH_TOKEN) throw Error('Only the main paper workflow can publish alerts');
  await runAlerts({ store: reportStore(process.env.GH_TOKEN), topic: process.env.PAPER_NTFY_TOPIC,
    test: process.env.SEND_TEST === 'true' });
}
