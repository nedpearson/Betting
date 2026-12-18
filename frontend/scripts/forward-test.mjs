// One bounded collection pass, with a wait for the next cutoff on scheduled runs.
import { appendFile, readFile, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { captureBtc, settleBtc } from './btc-forward.mjs';
import { captureWeather, settleWeather } from './weather-forward.mjs';
import { Journal, slots, minute, start, end, stop } from './forward-journal.mjs';
import { captureDepth } from './forward-depth.mjs';

const publicFeeds = {
  capture: s => s.domain === 'btc' ? captureBtc(s.close) : captureWeather(s.date, s.city),
  depth: captureDepth,
  settle: async entry => {
    if (entry.row.features.city) return settleWeather(entry.row);
    const labels = await settleBtc(entry.row);
    const match = labels?.ranges.find(r => r.ticker === entry.ticker);
    if (!match) return null;
    return {outcome:match.outcome, settledAt:match.settledAt};
  },
};
const clock = {now:Date.now, sleep};
const firstDigest = 'bbc3e85d9a27e25d1e8f149263f9702ed749674385ebd9e2df5bfed06d73ea72';

export function loadJournal(text, now) {
  const records = text.trim().split('\n').map(s => JSON.parse(s));
  if (records[0]?.digest !== firstDigest || !text.endsWith('\n')) throw Error('Missing initial lock or incomplete journal');
  return new Journal(records, now);
}

export function due(journal, now) {
  return slots.filter(s => !journal.entries.has(s.id) && now >= s.at && now < s.deadline);
}

export function missExpired(journal, now) {
  for (const s of slots) {
    if (!journal.entries.has(s.id) && now >= s.deadline) {
      journal.append({type:'missed', id:s.id}, now);
    }
  }
}

export async function captureSlot(journal, slot, feeds = publicFeeds, time = clock) {
  if (journal.entries.has(slot.id) || time.now() < slot.at || time.now() >= slot.deadline) return;
  const row = await feeds.capture(slot);
  const forecast = journal.evaluate(slot, row);
  // Depth is diagnostic only. A missing book must never select the sample.
  const depth = await feeds.depth(forecast.ticker).catch(() => null);
  const recorded = time.now();
  if (recorded >= slot.deadline) return;
  journal.lock(slot, row, forecast, depth, recorded);
}

export async function resolvePending(journal, feeds = publicFeeds, time = clock) {
  // Keep time for the next cutoff even if multiple older feeds time out.
  // Weather retrieval has three 20-second attempts plus backoff.
  const next = slots.find(s => s.at > time.now() && !journal.entries.has(s.id));
  const budget = Math.min(time.now() + 3*minute, (next?.at ?? stop) - 90_000);
  for (const entry of journal.entries.values()) {
    if (time.now() >= budget) break;
    if (entry.type !== 'forecast' || journal.labels.has(entry.id) || time.now() < Date.parse(entry.row.close)) continue;
    try {
      const label = await feeds.settle(entry);
      if (label && time.now() < stop) journal.resolve(entry, label, time.now());
    } catch {
      console.warn('Pending settlement, will retry',entry.id);
    }
  }
}

async function captureAvailable(journal) {
  // Exact completed candles may appear a few seconds after the boundary.
  for (let attempt = 0; attempt < 5; attempt++) {
    const open = due(journal, Date.now());
    if (!open.length) break;
    await Promise.all(open.map(async s => {
      try { await captureSlot(journal, s); }
      catch (err) { console.warn('Unavailable forecast', s.id, err.message.slice(0,150)); }
    }));
    const waiting = due(journal, Date.now());
    if (!waiting.length || attempt === 4) break;
    const interval = waiting[0].domain === 'btc' ? 6500 : [15000, 45000, 90000, 150000][attempt];
    const left = waiting[0].deadline - Date.now();
    if (left <= interval + 1000) break;
    await sleep(interval);
  }
}

export async function collect(dir, scheduled = false) {
  const path = join(dir, 'records.jsonl');
  const initial = await readFile(path, 'utf8');
  const journal = loadJournal(initial, Date.now());
  const count = journal.records.length;
  if (Date.now() < start || Date.now() >= stop) throw Error('Outside paper test and settlement window');
  // Capture immediately on late starts. Never backfill a missed timestamp.
  const active = due(journal, Date.now()).length > 0;
  if (active) await captureAvailable(journal);
  if (!active || Date.now() >= end) await resolvePending(journal);
  if (scheduled && !active) {
    const next = slots.find(s => !journal.entries.has(s.id) && s.deadline > Date.now());
    const delay = next && next.at + 5500 - Date.now();
    if (delay > 0 && delay <= 14*minute) {
      console.log('Waiting for completed candle', next.id);
      await sleep(delay);
    }
  }
  if (!active) await captureAvailable(journal);
  const now = Date.now();
  if (now >= stop) throw Error('Collection window ended');
  missExpired(journal, now);
  const report = journal.report(now);
  const additions = journal.records.slice(count);
  if (additions.length) {
    const lines = additions.map(record => JSON.stringify(record) + '\n').join('');
    loadJournal(initial + lines, now);
    await appendFile(path, lines);
  }
  const out = join(dir, 'summary.json');
  await writeFile(out + '.tmp', JSON.stringify(report,null,2) + '\n');
  await rename(out + '.tmp', out);
  console.log('New entries', additions.length, 'BTC recorded', report.btc.recorded,
    'weather recorded', report.weather.recorded, 'pending', report.btc.pending + report.weather.pending,
    'missed', report.btc.missed + report.weather.missed);
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [dir, flag] = process.argv.slice(2);
  if (!dir || (flag && flag !== '--scheduled')) throw Error('Expected results/forward [--scheduled]');
  await collect(dir, flag === '--scheduled');
}
