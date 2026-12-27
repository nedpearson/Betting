import { useCallback, useEffect, useRef, useState } from 'react';
import { useTick } from '../weatherOddsStore';
import { portfolioCount, portfolioMoney, portfolioTimestamp, resultCents, settlementResult } from './portfolioDisplay';

type PaperRow = {
  ticker: string; side: 'YES' | 'NO'; contracts: number; remaining: number; sold: number;
  fees: number; proceeds: number; lastLimit: number | null; updatedAt: string;
  status: 'OPEN' | 'CLOSED' | 'SETTLED'; pnl: number | null;
};
type Snapshot = { enabled: boolean; checkedAt: string | null; rows: PaperRow[] };
const dated = (v: unknown) => typeof v === 'string' && /(Z|[+-]\d\d:\d\d)$/.test(v) && Number.isFinite(Date.parse(v));
const final = (row: PaperRow) => row.status === 'CLOSED' || row.status === 'SETTLED';
function valid(data: Snapshot) {
  return typeof data?.enabled === 'boolean' && (data.checkedAt === null || dated(data.checkedAt)) &&
    Array.isArray(data.rows) && data.rows.every(r => r && typeof r.ticker === 'string' && r.ticker.trim() &&
      ['YES','NO'].includes(r.side) && ['OPEN','CLOSED','SETTLED'].includes(r.status) &&
      [r.contracts,r.remaining,r.sold,r.fees,r.proceeds].every(n => Number.isFinite(n) && n >= 0) &&
      r.contracts > 0 && r.sold + r.remaining <= r.contracts + 1e-8 && dated(r.updatedAt) &&
      (r.lastLimit === null || (Number.isFinite(r.lastLimit) && r.lastLimit > 0 && r.lastLimit < 1)) &&
      (final(r) ? Number.isFinite(r.pnl) : r.pnl === null));
}

function Ledger({rows}:{rows:PaperRow[]}) {
  const columns = ['Position', 'Sold / copied', 'Remaining', 'Last limit', 'Exit fees', 'Net proceeds', 'Final P&L'];
  return <details className="border-t border-zinc-800 pt-2">
    <summary className="cursor-pointer py-1 font-medium text-sky-200">Simulated positions ({rows.length})</summary>
    <table aria-label="Paper exit history" className="mt-2 block w-full text-left text-xs lg:table">
      <thead className="text-zinc-400 max-lg:sr-only"><tr>
        {columns.map(c => <th key={c} className="py-2 text-right font-medium first:text-left">{c}</th>)}
      </tr></thead>
      <tbody className="block divide-y divide-zinc-800 lg:table-row-group">
        {rows.map((r,i) => <tr key={r.ticker+'-'+i} className="grid grid-cols-3 gap-2 py-3 lg:table-row">
          <th scope="row" className="col-span-3 text-left font-medium text-zinc-200 lg:py-3">
            {r.ticker} · {r.side} <span className="ml-1 text-sky-200">{r.status}</span>
            <time dateTime={r.updatedAt} className="mt-1 block font-normal text-zinc-400">{portfolioTimestamp(r.updatedAt)}</time>
          </th>
          {[portfolioCount(r.sold)+' / '+portfolioCount(r.contracts), portfolioCount(r.remaining),
            r.lastLimit === null ? '—' : Number((r.lastLimit * 100).toFixed(2))+'¢',
            portfolioMoney(r.fees), portfolioMoney(r.proceeds),
            r.pnl === null ? 'Pending' : settlementResult(r.pnl)].map((value,j) =>
            <td key={columns[j+1]} className="min-w-0 text-zinc-200 lg:text-right">
              <span className="mb-0.5 block text-zinc-400 lg:hidden">{columns[j+1]}</span>{value}
            </td>)}
        </tr>)}
      </tbody>
    </table>
    <p className="text-zinc-400">Net proceeds already exclude simulated sale fees. Final P&amp;L includes fees and appears only after exit or settlement.</p>
  </details>;
}

export function PaperExits() {
  const [data,setData] = useState<Snapshot | null>(null);
  const [message,setMessage] = useState('');
  const [saving,setSaving] = useState(false);
  const active = useRef<{run:AbortController; write:boolean} | null>(null);
  const now = useTick(10000);
  const load = useCallback(async (enabled?:boolean) => {
    const write = enabled !== undefined;
    if (document.hidden || (active.current && (!write || active.current.write))) return;
    // An explicit setting change supersedes a background poll.
    active.current?.run.abort();
    const run = new AbortController();
    active.current = {run,write};
    if (write) setSaving(true);
    try {
      const res = await fetch(write ? '/api/portfolio?watch=paper-state' : '/api/portfolio?watch=paper', {
        credentials:'same-origin', cache:'no-store', redirect:'error',
        signal:AbortSignal.any([run.signal,AbortSignal.timeout(12000)]),
        ...(write && {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({enabled})}),
      });
      if (!res.ok) throw Error();
      const next:Snapshot = await res.json();
      if (!valid(next) || (write && next.enabled !== enabled)) throw Error();
      if (!run.signal.aborted) { setData(next); setMessage(''); }
    } catch {
      if (!run.signal.aborted) {
        setData(null);
        setMessage(write ? 'Could not confirm the paper setting. Waiting for a fresh status.' : 'Paper status unavailable. Waiting for a fresh check.');
      }
    } finally {
      if (active.current?.run === run) { active.current = null; setSaving(false); }
    }
  },[]);
  useEffect(() => {
    const cancel = () => { active.current?.run.abort(); active.current = null; };
    const clear = () => { cancel(); setData(null); setSaving(false); setMessage(''); };
    const visible = () => { if (document.hidden) clear(); else void load(); };
    const timer = window.setInterval(() => void load(),30000);
    const stop = () => {
      cancel();
      clearInterval(timer);
      document.removeEventListener('visibilitychange',visible);
      window.removeEventListener('boi:identity-changed',reset);
    };
    function reset() { stop(); clear(); }
    document.addEventListener('visibilitychange',visible);
    window.addEventListener('boi:identity-changed',reset);
    void load();
    return stop;
  },[load]);

  const age = data?.checkedAt ? Math.max(now,Date.now()) - Date.parse(data.checkedAt) : null;
  const stale = data?.enabled && (age == null || age < -5000 || age >= 90000);
  const rows = stale ? [] : data?.rows ?? [];
  const completed = rows.filter(final);
  const pnl = completed.reduce((sum,r) => sum + r.pnl,0);
  const tone = resultCents(pnl) < 0 ? 'text-rose-300' : resultCents(pnl) > 0 ? 'text-emerald-300' : 'text-zinc-200';
  return <section aria-label="Paper exits" className="min-w-0 space-y-3 rounded-2xl border border-sky-300/20 bg-sky-400/[.035] p-3 text-xs tabular-nums text-zinc-300 [overflow-wrap:anywhere] sm:p-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h3 className="text-base font-semibold text-zinc-100">Paper exits <span className="text-xs font-medium text-sky-200">· Simulation only</span></h3>
        <p role="status" className="mt-1 text-zinc-400">{message || (!data ? 'Checking paper status…' : <>
          {!data.enabled ? 'Paused' : stale ? 'Waiting for a fresh check' : 'Running'}
          {data.checkedAt && <> · Last check <time dateTime={data.checkedAt}>{portfolioTimestamp(data.checkedAt)}</time></>}
        </>)}</p>
      </div>
      {data && <button type="button" disabled={saving} onClick={() => void load(!data.enabled)}
        className="min-h-10 rounded-lg border border-sky-300/30 px-3 font-semibold text-sky-200 hover:bg-sky-300/10 disabled:opacity-50">
        {saving ? 'Saving…' : data.enabled ? 'Pause paper exits' : 'Resume paper exits'}
      </button>}
    </div>
    <p>For each city and date, the simulation copies the first eligible group of weather holdings once. It follows <strong>Reduce risk</strong>, simulates at most one sale per position using available bids and estimated fees, and holds the rest to settlement. Kalshi orders stay untouched.</p>
    {rows.length > 0 ? <>
      <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
        <span>{rows.filter(r=>r.status==='OPEN').length} open · {completed.length} finished</span>
        <span>Net proceeds <strong className="text-zinc-100">{portfolioMoney(rows.reduce((sum,r)=>sum+r.proceeds,0))}</strong></span>
        <span>Final P&amp;L <strong className={tone}>{completed.length ? settlementResult(pnl) : 'Pending'}</strong></span>
      </div>
      <Ledger rows={rows}/>
    </> : data && !stale && <p className="text-zinc-400">No simulated positions yet.</p>}
  </section>;
}
