import { useEffect, useId, useState } from 'react';
import { CalendarDays, ChevronDown } from 'lucide-react';
import seed from '../forwardSummary.json';
import { day, money, strategies, timestamp, validScore, type Counts, type Domain, type MatchedScore, type Strategy } from './forwardScores';

const source = 'https://raw.githubusercontent.com/nedpearson/Betting/paper-reports/forward/daily.jsonl';
const start = timestamp(seed.comparison.start), end = timestamp(seed.end);
const limit = 1_048_576;
const names = { prior: 'Current', raw: 'Revised', winner: 'Winner + value' };
const central = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Chicago', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
});
type DailyScore = Omit<MatchedScore, 'paper'> & { paper: Omit<MatchedScore['paper'], 'curve'> };
type Group = Counts & { scores: Record<Strategy, DailyScore> | null };
type Report = { version: number; day: number; start: string; end: string; daily: Record<Domain, Group> };

function validDay(g: Group, previousPending: number, max: number) {
  if (!g || ![g.recorded, g.pending, g.settled, g.missed].every(n => Number.isSafeInteger(n) && n >= 0 && n <= max)) return false;
  // A settlement can be recorded days after the forecast locked.
  if (g.recorded + previousPending !== g.pending + g.settled) return false;
  if (!g.settled) return g.scores === null;
  return strategies.every(k => validScore(g.scores?.[k], g.settled, k));
}

async function loadDays(signal: AbortSignal): Promise<Report[]> {
  const res = await fetch(source, {
    credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', redirect: 'error', signal,
  });
  if (!res.ok || Number(res.headers.get('content-length')) > limit) throw Error();
  const raw = await res.text();
  if (!raw) return [];
  if (raw.length > limit || !raw.endsWith('\n')) throw Error();
  const days: Report[] = [];
  let from = start;
  for (const line of raw.trimEnd().split('\n')) {
    const r: Report = JSON.parse(line);
    const previous = days.at(-1)?.daily;
    // Day 30 ends at the collection cutoff. Three settlement days follow.
    const until = from < end ? Math.min(from + day, end) : from + day;
    if (r.version !== 1 || r.day !== days.length + 1 || timestamp(r.start) !== from || timestamp(r.end) !== until
      || until > end + 3 * day || until > Date.now() || !validDay(r.daily.btc, previous?.btc.pending ?? 0, 720)
      || !validDay(r.daily.weather, previous?.weather.pending ?? 0, 120)) throw Error();
    days.push(r);
    from = until;
  }
  return days.reverse();
}

function Results({ title, group }: { title: string; group: Group }) {
  const { scores, settled, pending, missed } = group;
  return <div>
    <h5 className="font-semibold text-white">{title}{' '}
      <span className="ml-1 text-xs font-normal text-zinc-400">{settled} settled · {pending} pending · {missed} missed</span>
    </h5>
    {scores ? <div className="overflow-x-auto">
      <table aria-label={title + ' daily results'} className="w-full text-right text-xs tabular-nums sm:text-sm [&_td]:pl-1 [&_th]:py-2 [&_th]:font-medium [&_th:first-child]:text-left">
        <thead className="text-zinc-400"><tr>
          <th>Strategy</th><th>Accuracy</th><th>Win rate</th><th>Net</th>
        </tr></thead>
        <tbody>{strategies.map(k => {
          const { accuracy, paper: p } = scores[k];
          const net = p.netWithHalfCentSlippage;
          return <tr key={k} className="border-t border-zinc-800 text-zinc-200">
            <th scope="row">{names[k]}</th>
            <td>{(accuracy * 100).toFixed(1)}%</td>
            <td>{p.trades ? <>
              {(100 * p.wins / p.trades).toFixed(1)}%
              <span className="block text-xs text-zinc-400">{p.wins} of {p.trades}</span>
            </> : 'No trades'}</td>
            <td className={net > 0 ? 'text-emerald-300' : net < 0 ? 'text-rose-300' : ''}>{p.trades ? money.format(net) : '—'}</td>
          </tr>;
        })}</tbody>
      </table>
    </div> : <p className="mt-1 text-xs text-zinc-400">No settlements recorded this day.</p>}
  </div>;
}

function Reports({ revision }: { revision: number }) {
  const [days, setDays] = useState<Report[] | 'error' | null>(null);
  const [selected, select] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    let active = true;
    setDays(null);
    loadDays(controller.signal).then(rows => { if (active) setDays(rows); })
      .catch(() => { if (active) setDays('error'); }).finally(() => clearTimeout(timer));
    return () => { active = false; clearTimeout(timer); controller.abort(); };
  }, [revision]);

  if (!days) return <p role="status">Loading daily results…</p>;
  if (days === 'error') return <p role="status">Daily results unavailable. Use Refresh results to try again.</p>;
  if (!days.length) return <p role="status">The first report covers the day ending {central.format(start + day)}. It appears after the next update following that cutoff.</p>;
  const report = days.find(r => r.end === selected) ?? days[0];
  return <>
    <label className="flex flex-wrap items-center gap-2">
      Day ending
      <select className="min-h-11 max-w-full rounded-lg border border-zinc-700 bg-zinc-900 px-2 text-white"
        value={report.end} onChange={event => select(event.target.value)}>
        {days.map(r => <option key={r.end} value={r.end}>{central.format(timestamp(r.end))}</option>)}
      </select>
    </label>
    <Results title="Bitcoin" group={report.daily.btc}/>
    <Results title="Weather" group={report.daily.weather}/>
    <p className="text-xs leading-relaxed text-zinc-400">Accuracy covers all forecasts settled that day. Win rate counts only paper trades. Net includes fees and 0.5¢ slippage per contract.</p>
  </>;
}

export function DailyResults({ revision, initiallyOpen }: { revision: number; initiallyOpen: boolean }) {
  const [open, setOpen] = useState(initiallyOpen);
  const id = useId();
  return <div id="paper-daily" className="scroll-mt-24 rounded-xl border border-zinc-800 bg-zinc-900/40">
    <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}
      className="flex min-h-11 w-full items-center gap-2 rounded-xl px-3 text-left text-sm font-medium text-zinc-200 hover:text-white">
      <CalendarDays className="size-4" aria-hidden="true"/>Daily paper test results
      <ChevronDown className={'ml-auto size-4' + (open ? ' rotate-180' : '')} aria-hidden="true"/>
    </button>
    <div id={id} hidden={!open} className="space-y-3 border-t border-zinc-800 p-3 text-sm text-zinc-300">
      {open && <Reports revision={revision}/>}
    </div>
  </div>;
}
