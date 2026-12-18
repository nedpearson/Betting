// Derive closed intervals from a validated, chronological Journal.records array.
// Reporting is independent of collection and never modifies past locks or picks.
import { end, iso, stop } from './forward-journal.mjs';
import { score, winnerStart } from './winner-paper.mjs';

const day = 86_400_000;
const strategies = ['prior', 'raw', 'winner'];
const cities = ['nyc', 'mia', 'chi', 'lax'];

function summarize(events, open) {
  function group(include) {
    const rows = events.results.filter(include);
    const scores = rows.length ? Object.fromEntries(strategies.map(key => {
      // One bucket suffices. The score function computes drawdown in journal
      // order before chart aggregation. No chart samples go into the ledger.
      const { paper: { curve, ...paper }, ...forecast } = score(rows, key, 1);
      return [key, { ...forecast, paper: { ...paper, losses: paper.trades - paper.wins } }];
    })) : null;
    return {
      recorded: events.forecasts.filter(include).length,
      settled: rows.length,
      pending: open.filter(include).length,
      missed: events.misses.filter(include).length,
      scores,
    };
  }
  return {
    combined: group(() => true),
    btc: group(r => r.station === 'btc'),
    weather: group(r => r.station !== 'btc'),
    cities: Object.fromEntries(cities.map(city => [city, group(r => r.station === city)])),
  };
}

const empty = () => ({ forecasts: [], misses: [], results: [] });

// Daily counts are new journal events. Pending is the balance at the end
// of each interval and may include forecasts from several previous days.
export function dailyRecords(records, now) {
  const ledger = [], cumulative = empty(), pending = new Map();
  let cursor = 0;
  for (let start = winnerStart; start < stop;) {
    const collecting = start < end;
    // Close the shorter final collection day at the original cutoff, then
    // allow three full 24-hour periods for delayed settlements.
    const until = Math.min(start + day, collecting ? end : stop);
    if (until > now) break;
    const daily = empty();
    while (cursor < records.length && Date.parse(records[cursor].recordedAt) < until) {
      const event = records[cursor++];
      const [station, cutoff] = event.id.split('/');
      if (Date.parse(cutoff) < winnerStart) continue;
      if (event.type === 'forecast') {
        const entry = { ...event, station };
        pending.set(event.id, entry);
        daily.forecasts.push(entry);
      } else if (event.type === 'missed') {
        daily.misses.push({ station });
      } else {
        const entry = pending.get(event.id);
        if (!entry || entry.digest !== event.forecast) throw Error('Unmatched daily result');
        daily.results.push({ ...entry, outcome: event.label.outcome, day: 0 });
        pending.delete(event.id);
      }
    }
    for (const key of Object.keys(daily)) cumulative[key].push(...daily[key]);
    const open = [...pending.values()];
    ledger.push({
      version: 1, day: ledger.length + 1, phase: collecting ? 'collection' : 'settlement',
      start: iso(start), end: iso(until), journalDigest: records[cursor - 1]?.digest ?? null,
      daily: summarize(daily, open), cumulative: summarize(cumulative, open),
    });
    start = until;
  }
  return ledger;
}
