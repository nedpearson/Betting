import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import seed from '../forwardSummary.json';

const source = 'https://raw.githubusercontent.com/nedpearson/Betting/research-results/forward/summary.json';
const day = 86_400_000;
const models = {
  prior: 'Previous model', raw: 'New model', blend: 'New + market',
  priorBlend: 'Previous + market', rolling: 'Rolling adjustment', market: 'Market midpoint',
};
type Domain = 'btc' | 'weather';
type Variant = keyof typeof models;
type Paper = { observed: number; supported: number; trades: number; wins: number; net: number; netWithHalfCentSlippage: number };
type Score = { accuracy: number; brier: number; logLoss: number; paper: Paper | null };
type Group = {
  recorded: number; settled: number; pending: number; missed: number;
  scores: Partial<Record<Variant, Score>> | null;
};
type Summary = { version: 1; start: string; end: string; updated: string; btc: Group; weather: Group };

const variants = (domain: Domain) => (Object.keys(models) as Variant[]).filter(k => domain === 'weather' || k !== 'rolling');
const count = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const unit = (n: unknown) => typeof n === 'number' && n >= 0 && n <= 1;
function timestamp(s: unknown) {
  if (typeof s !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{3})?Z$/.test(s)) return NaN;
  const ms = Date.parse(s);
  const canonical = s.includes('.') ? s : s.slice(0, -1) + '.000Z';
  return Number.isFinite(ms) && new Date(ms).toISOString() === canonical ? ms : NaN;
}

function validScore(s: Score, n: number, model: Variant) {
  if (!s || !unit(s.accuracy) || !unit(s.brier) || !Number.isFinite(s.logLoss) || s.logLoss < 0) return false;
  const p = s.paper;
  if (model === 'market') return p === null;
  return !!p && count(p.trades) && p.trades <= n && count(p.wins) && p.wins <= p.trades
    && count(p.observed) && p.observed <= p.trades && count(p.supported) && p.supported <= p.observed
    && Number.isFinite(p.net) && p.net <= p.wins && p.net >= p.wins - 1.02 * p.trades
    && Number.isFinite(p.netWithHalfCentSlippage)
    && Math.abs(p.net - p.trades * 0.005 - p.netWithHalfCentSlippage) <= 0.000001;
}
function validGroup(g: Group, domain: Domain) {
  if (!g || ![g.recorded, g.settled, g.pending, g.missed].every(count)
    || g.pending + g.settled !== g.recorded) return false;
  if (!g.settled) return g.scores === null;
  const keys = variants(domain), scores = g.scores;
  return !!scores && Object.keys(scores).length === keys.length && keys.every(k => validScore(scores[k]!, g.settled, k));
}

// Only this test window may replace the bundled snapshot. The collection deadline
// is separate from the last settlement, which can legitimately arrive later.
function validSummary(data: unknown): data is Summary {
  const s = data as Summary;
  if (!s || s.version !== 1 || s.start !== seed.start || s.end !== seed.end) return false;
  const start = timestamp(s.start), end = timestamp(s.end), at = timestamp(s.updated);
  return end - start === 30 * day && at >= timestamp(seed.updated) && at <= Date.now() + 300_000
    && at >= start && validGroup(s.btc, 'btc') && validGroup(s.weather, 'weather')
    && s.btc.recorded + s.btc.missed <= 720 && s.weather.recorded + s.weather.missed <= 120;
}

const utc = (s: string) => s.slice(0, 16).replace('T', ' ');
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 3 });

function ForwardScores({ scores, domain }: { scores: NonNullable<Group['scores']>; domain: Domain }) {
  return <>
    <div className="overflow-x-auto">
    <table className="w-full text-right text-xs tabular-nums sm:text-sm [&_td]:pl-2 [&_th]:pl-2 [&_th:first-child]:pl-0" aria-label="Settled forward forecasts">
      <thead className="text-zinc-400"><tr>
        <th className="py-2 text-left">Model</th><th>Accuracy</th><th>Brier</th><th>Wins / trades</th><th>Net</th>
      </tr></thead>
      <tbody>{variants(domain).map(key => {
        const { accuracy, brier, paper } = scores[key]!;
        return <tr key={key} className="border-t border-zinc-800 text-zinc-200">
          <th scope="row" className="py-2 pr-2 text-left font-medium">
            {models[key]}
            {paper && paper.trades > 0 && <span className="block text-xs font-normal text-zinc-400">{paper.observed ? 'Book support ' + paper.supported + '/' + paper.observed : 'No book observed'}</span>}
          </th>
          <td>{(accuracy * 100).toFixed(1)}%</td><td>{brier.toFixed(4)}</td>
          <td>{paper ? paper.wins + ' / ' + paper.trades : '—'}</td>
          <td>{paper?.trades ? money.format(paper.netWithHalfCentSlippage) : '—'}</td>
        </tr>;
      })}</tbody>
    </table>
    </div>
    <div className="space-y-1 text-xs leading-relaxed text-zinc-400">
      <p>Accuracy counts outcomes predicted at a 50% cutoff. A lower-probability side may still qualify for a simulated trade if its price is low enough. Lower Brier scores are better. The market midpoint is a benchmark only. A dash means no simulated trades.</p>
      <p>Net includes fees and 0.5¢ slippage per contract. It assumes one fill at the cutoff price. Quotes may move before recording.</p>
      <p>Book support counts offers at that price or better among entries with a later book snapshot. It does not change net.</p>
    </div>
  </>;
}

export function ForwardTest() {
  const [domain, setDomain] = useState<Domain>('btc');
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [remote, setRemote] = useState<Summary | null>(null);
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    async function refresh() {
      setLoading(true);
      try {
        const response = await fetch(source, {
          credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', redirect: 'error', signal: controller.signal,
        });
        if (!response.ok || Number(response.headers.get('content-length')) > 65536) throw Error();
        const raw = await response.text();
        if (raw.length > 65536) throw Error();
        const summary: unknown = JSON.parse(raw);
        if (!validSummary(summary)) throw Error();
        if (active) setRemote(summary);
      } catch {
        if (active) setRemote(null);
      } finally {
        clearTimeout(timer);
        if (active) setLoading(false);
      }
    }
    void refresh();
    return () => { active = false; clearTimeout(timer); controller.abort(); };
  }, [revision]);

  const summary: Summary | null = remote ?? (validSummary(seed) ? seed : null);
  const group = summary?.[domain];
  const elapsed = summary ? Math.min(30, Math.max(0, (timestamp(summary.updated) - timestamp(summary.start)) / day)) : 0;
  return <section aria-label="30-day forward test" className="space-y-3 rounded-2xl border border-emerald-400/20 bg-[#0c1114] p-4 text-sm sm:p-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-lg font-semibold text-white">30-day forward test</h3>
      <button type="button" disabled={loading} onClick={() => setRevision(n => n + 1)}
        className="flex min-h-11 items-center gap-2 rounded-xl border border-zinc-700 px-3 text-emerald-200 disabled:opacity-60">
        <RefreshCw className="size-4" aria-hidden="true"/>Refresh results
      </button>
    </div>
    <p className="text-zinc-300">Forecasts lock before market close. Each qualifying trade simulates one contract. No live orders or changes to picks.</p>
    <p role="status" className="text-xs text-zinc-400">
      {loading ? 'Checking GitHub… ' : remote ? 'GitHub summary · ' : 'GitHub update unavailable. '}
      {summary ? <>{!remote && 'Bundled snapshot · '}<time dateTime={summary.updated}>{utc(summary.updated)} UTC</time></> : 'No valid snapshot.'}
    </p>
    {summary && group && <>
      <div className="space-y-1 text-xs text-zinc-400">
        <progress aria-label="Collection period elapsed at last update" className="block h-1.5 w-full accent-emerald-400" max={30} value={elapsed}/>
        <p>{utc(summary.start)} to {utc(summary.end)} UTC · {Math.floor(elapsed)} of 30 days elapsed at update</p>
      </div>
      <div role="group" aria-label="Forward test market" className="inline-flex gap-1 rounded-xl bg-zinc-900 p-1">
        {(['btc', 'weather'] as const).map(key => <button key={key} type="button" aria-pressed={key === domain}
          className="min-h-11 rounded-lg px-4 text-zinc-400 aria-pressed:bg-emerald-400/10 aria-pressed:text-emerald-200"
          onClick={() => setDomain(key)}>{key === 'btc' ? 'Bitcoin' : 'Weather'}</button>)}
      </div>
      <dl className="grid grid-cols-2 gap-2 min-[400px]:grid-cols-4">
        {([['Recorded', group.recorded], ['Pending', group.pending], ['Settled', group.settled], ['Missed', group.missed]] as const)
          .map(([label, value]) => <div key={label} className="rounded-xl bg-zinc-900/70 p-2 sm:px-4">
            <dt className="text-xs text-zinc-400">{label}</dt><dd className="text-xl font-semibold tabular-nums text-white">{value}</dd>
          </div>)}
      </dl>
      {group.scores ? <ForwardScores domain={domain} scores={group.scores}/>
        : <p className="text-zinc-300">{group.recorded ? 'Awaiting settlement. Scores appear after the first verified result.' : 'No forecasts recorded for this market yet.'}</p>}
      <p className="text-xs text-zinc-400">Missed slots stay empty. The historical comparison below uses a separate sample.</p>
    </>}
  </section>;
}
