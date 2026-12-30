import { useEffect, useRef, useState } from 'react';

type Report = {
  positions: number; positive: number; negative: number; flat: number;
  first: string | null; last: string | null; checkedAt: string;
  realizedMicros: number; feesMicros: number; netMicros: number;
  payoffs: {gains:number; losses:number; best:number; worst:number; feeFlips:number};
};

const usd = new Intl.NumberFormat('en-US', {style:'currency', currency:'USD', maximumFractionDigits:6});
const amount = (n:number) => usd.format(n / 1_000_000);
const date = (s:unknown): s is string => typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) && new Date(s).toISOString().startsWith(s);

function verified(r: Report) {
  if (!r || Object.keys(r).length !== 11 || !r.payoffs || ![r.positions,r.positive,r.negative,r.flat,r.feesMicros]
    .every(n => Number.isSafeInteger(n) && n >= 0) || !Number.isSafeInteger(r.realizedMicros) ||
    !Number.isSafeInteger(r.netMicros) || r.realizedMicros - r.feesMicros !== r.netMicros ||
    typeof r.checkedAt !== 'string' || !Number.isFinite(Date.parse(r.checkedAt))) return false;
  const days = r.positive + r.negative + r.flat;
  const {gains,losses,best,worst,feeFlips} = r.payoffs;
  if (![gains,losses,best,worst,feeFlips,days].every(n => Number.isSafeInteger(n) && n>=0) ||
      gains-losses!==r.netMicros || feeFlips>r.negative+r.flat ||
      (r.positive ? !best || best>gains || best*r.positive<gains : best!==0 || gains!==0) ||
      (r.negative ? !worst || worst>losses || worst*r.negative<losses : worst!==0 || losses!==0)) return false;
  return r.positions > 0 ? days > 0 && days <= r.positions && date(r.first) && date(r.last) && r.first <= r.last
    : days === 0 && r.first === null && r.last === null && r.realizedMicros === 0 && r.feesMicros === 0;
}

const percent = (rate:number) => (rate*100).toFixed(1)+'%';
function Payoffs({report:r}:{report:Report}) {
  const {gains,losses,best,worst,feeFlips}=r.payoffs;
  const decided=r.positive+r.negative;
  const win=r.positive ? gains/r.positive : null;
  const loss=r.negative ? losses/r.negative : null;
  const even=win!==null && loss!==null ? loss/(loss+win) : null;
  return <div className="space-y-3 border-t border-zinc-800 pt-3">
    <dl className="grid grid-cols-2 gap-3 tabular-nums sm:grid-cols-4">
      <div><dt>Win rate</dt><dd className="font-semibold text-white">{decided ? percent(r.positive/decided) : '—'}</dd></div>
      <div><dt>Break-even rate</dt><dd className="font-semibold text-white">{even===null ? '—' : percent(even)}</dd></div>
      <div><dt>Average win</dt><dd className="font-semibold text-emerald-300">{win===null ? '—' : amount(Math.round(win))}</dd></div>
      <div><dt>Average loss</dt><dd className="font-semibold text-rose-300">{loss===null ? '—' : amount(-Math.round(loss))}</dd></div>
    </dl>
    <p className="text-xs leading-relaxed text-zinc-400">
      Rates exclude flat city-days. {even===null ? 'Break-even needs both wins and losses.' :
        'Break-even assumes the same average win and loss after fees. Future payouts can differ.'}
    </p>
    {decided>0 && <div className="space-y-1 rounded-lg bg-black/20 p-3 tabular-nums">
      {r.negative>0 && <p>Largest city-day loss <strong className="text-rose-300">{amount(-worst)}</strong></p>}
      {r.positive>0 && decided>1 && <p>Net without the largest win <strong className={r.netMicros<best ? 'text-rose-300' : 'text-white'}>{amount(r.netMicros-best)}</strong></p>}
    </div>}
    {feeFlips>0 && <p className="text-amber-200">Fees erased the gain on {feeFlips} {feeFlips===1?'city-day':'city-days'}.</p>}
  </div>;
}

export function WeatherResults() {
  const [report, setReport] = useState<Report | null>(null);
  const [state, setState] = useState<'idle' | 'loading' | 'failed'>('idle');
  const active = useRef<AbortController | null>(null);
  useEffect(() => {
    const reset = () => {
      active.current?.abort();
      active.current = null;
      setReport(null);
      setState('idle');
    };
    window.addEventListener('boi:identity-changed', reset);
    window.addEventListener('pagehide', reset);
    return () => {
      window.removeEventListener('boi:identity-changed', reset);
      window.removeEventListener('pagehide', reset);
      active.current?.abort();
      active.current = null;
    };
  }, []);

  async function inspect() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setState('loading');
    setReport(null);
    const timer = window.setTimeout(() => controller.abort(), 25000);
    try {
      const response = await fetch('/api/portfolio?results=weather-payoffs', {
        cache:'no-store', credentials:'same-origin', redirect:'error', signal:controller.signal,
      });
      if (active.current !== controller) return;
      if (response.status === 401 || response.status === 403) window.dispatchEvent(new Event('boi:recheck'));
      if (!response.ok) throw Error();
      const result = await response.json();
      if (!verified(result) || controller.signal.aborted) throw Error();
      if (active.current === controller) {
        setReport(result);
        setState('idle');
      }
    } catch {
      if (active.current === controller) setState('failed');
    } finally {
      window.clearTimeout(timer);
      if (active.current === controller) active.current = null;
    }
  }

  return <section aria-label="Settled weather results" className="space-y-3 rounded-2xl border border-zinc-800 p-4 text-sm text-zinc-300">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-base font-semibold text-white">Settled weather results</h3>
      <button type="button" disabled={state==='loading'} onClick={inspect}
        className="min-h-11 rounded-lg border border-zinc-600 px-3 font-medium text-sky-200 disabled:opacity-60">
        {state==='loading' ? 'Checking Kalshi…' : report ? 'Refresh results' : 'Check my results'}
      </button>
    </div>
    <p className="text-xs leading-relaxed text-zinc-400">Kalshi daily highs only. Each city and date counts once across all brackets.
      Excludes open, unsettled and archived positions. These totals cannot identify which trades followed a suggestion.</p>
    {state==='failed' && <p role="alert" className="text-amber-200">Couldn’t verify all results. Try again.</p>}
    {report && <div role="status" className="space-y-3">
      {report.positions === 0 ? <p>No settled daily highs in the available history.</p> : <>
        <dl className="grid gap-3 tabular-nums sm:grid-cols-3">
          <div><dt>After fees</dt><dd className={'text-xl font-bold ' + (report.netMicros < 0 ? 'text-rose-300' :
            report.netMicros > 0 ? 'text-emerald-300' : 'text-white')}>{amount(report.netMicros)}</dd></div>
          <div><dt>Realized before fees</dt><dd className="text-base text-white">{amount(report.realizedMicros)}</dd></div>
          <div><dt>Fees paid</dt><dd className="text-base text-white">{amount(report.feesMicros)}</dd></div>
        </dl>
        <p>{report.positive} positive · {report.negative} negative · {report.flat} flat after fees</p>
        <Payoffs report={report}/>
        <p className="text-xs text-zinc-400">{report.positions} market positions · {report.first} through {report.last}</p>
      </>}
      <p className="text-xs text-zinc-400">Checked {new Date(report.checkedAt).toLocaleString('en-US', {
        timeZone:'America/Chicago', dateStyle:'medium', timeStyle:'short',
      })} CT</p>
    </div>}
  </section>;
}
