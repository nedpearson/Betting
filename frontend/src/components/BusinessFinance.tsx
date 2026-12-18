import { useEffect, useState } from 'react';
import { ArrowUpRight, Download, FileSpreadsheet } from 'lucide-react';
import { memberRequest } from '../membership';

type Entry = {
  clientId: string;
  reference: string;
  settledAt: string;
  rateBps: number;
  netCents: number;
  commissionCents: number;
};
type Totals = { net: number; estimate: number; count: number };
type Props = { clients: { id: string; username: string }[]; onClient: (id: string) => void };

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const month = new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const money = (cents: number) => usd.format(cents / 100);
const panel = 'min-w-0 rounded-2xl border border-zinc-800 bg-[#0c1114]';
const field = 'mt-1.5 block min-h-11 w-full min-w-0 rounded-xl border border-zinc-700 bg-[#080c0e] px-2 text-base text-white [color-scheme:dark]';
const button = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold enabled:cursor-pointer disabled:opacity-50';
const action = button + ' border border-zinc-700 text-zinc-100 enabled:hover:bg-zinc-800';

function aggregate(rows: Entry[], key: (row: Entry) => string) {
  const groups = new Map<string, Totals>();
  for (const row of rows) {
    const id = key(row);
    const totals = groups.get(id) ?? { net: 0, estimate: 0, count: 0 };
    totals.net += row.netCents;
    // Each entry already includes its accepted rate, prior losses and high-water mark.
    totals.estimate += row.commissionCents;
    totals.count++;
    groups.set(id, totals);
  }
  return [...groups.entries()];
}

// Quote text fields and neutralize spreadsheet formulas. Keep signed amounts numeric.
function csvText(value: string) {
  const prefix = /^[\s\u0000-\u001f]*[=+@-]|^[\t\r\n]/.test(value) ? "'" : '';
  return '"' + prefix + value.replaceAll('"', '""') + '"';
}
function download(entries: Entry[], name: (id: string) => string) {
  const lines = [
    'Client,Statement reference,Settled at (UTC),Client net (USD),Rate (%),Estimated commission (USD)',
    ...entries.map(row => [
      csvText(name(row.clientId)), csvText(row.reference), csvText(row.settledAt),
      (row.netCents / 100).toFixed(2), (row.rateBps / 100).toFixed(2), (row.commissionCents / 100).toFixed(2),
    ].join(',')),
  ];
  const url = URL.createObjectURL(new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'client-statements-' + new Date().toISOString().slice(0, 10) + '.csv';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function BusinessFinance({ clients, onClient }: Props) {
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [error, setError] = useState('');
  const [client, setClient] = useState('');
  const [from, setFrom] = useState('');
  const [through, setThrough] = useState('');

  useEffect(() => {
    let current = true;
    memberRequest<{ entries: Entry[] }>('finance').then(result => {
      if (!current) return;
      // Supabase timestamps may include offsets. Filters and month boundaries use UTC.
      setEntries(result.entries.map(row => ({ ...row, settledAt: new Date(row.settledAt).toISOString() })));
    }).catch(() => { if (current) setError('Could not load financial records. Refresh to try again.'); });
    return () => { current = false; };
  }, []);

  if (error) return <p role="alert" className="text-sm text-rose-300">{error}</p>;
  if (!entries) return <p role="status" className="text-sm text-zinc-400">Loading financial records…</p>;

  const names = new Map(clients.map(c => [c.id, c.username]));
  const name = (id: string) => names.get(id) ?? 'Unavailable account';
  const invalid = !!from && !!through && from > through;
  const rows = entries.filter(row => {
    const day = row.settledAt.slice(0, 10);
    return (!client || row.clientId === client) && (!from || day >= from) && (!through || day <= through);
  });
  const byClient = aggregate(rows, r => r.clientId).sort((a, b) => b[1].estimate - a[1].estimate || name(a[0]).localeCompare(name(b[0])));
  const byMonth = aggregate(rows, r => r.settledAt.slice(0, 7)).sort(([a], [b]) => b.localeCompare(a));
  const maximum = byMonth.reduce((max, [, row]) => Math.max(max, row.estimate), 0);
  const estimate = byMonth.reduce((total, [, row]) => total + row.estimate, 0);
  const net = byMonth.reduce((total, [, row]) => total + row.net, 0);
  const filtered = !!(client || from || through);

  return <section className="space-y-4" aria-label="Financial dashboard">
    <div className={panel + ' space-y-4 p-4 sm:p-6'}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Financial dashboard</h2>
          <p className="mt-1 text-sm text-zinc-400">Recorded settlements in USD · Dates in UTC</p>
        </div>
        <button className={action} disabled={invalid || !rows.length} onClick={() => download(rows, name)}>
          <Download size={16} aria-hidden="true" /> Export CSV
        </button>
      </div>
      <div className="grid grid-cols-2 items-end gap-3 text-sm text-zinc-300 md:grid-cols-[minmax(0,1.5fr)_1fr_1fr_auto]">
        <label className="col-span-2 min-w-0 md:col-span-1">Client
          <select className={field} value={client} onChange={e => setClient(e.target.value)}>
            <option value="">All clients</option>
            {clients.map(c => <option key={c.id} value={c.id}>{c.username}</option>)}
          </select>
        </label>
        <label className="min-w-0">From
          <input className={field} type="date" value={from} onChange={e => setFrom(e.target.value)} />
        </label>
        <label className="min-w-0">Through
          <input className={field} type="date" aria-invalid={invalid} value={through} onChange={e => setThrough(e.target.value)} />
        </label>
        <button className={button + ' col-span-2 text-emerald-300 enabled:hover:bg-zinc-800 md:col-span-1'} disabled={!filtered}
          onClick={() => { setClient(''); setFrom(''); setThrough(''); }}>Clear filters</button>
      </div>
      {invalid ? <p className="text-sm text-rose-300" role="alert">The end date must be on or after the start date.</p>
        : rows.length > 0 && <dl className="grid grid-cols-2 gap-4 border-t border-zinc-800 pt-5 sm:grid-cols-[1.2fr_1.2fr_1fr_1fr]" aria-live="polite">
          {[
            ['Est. commission', money(estimate), 'text-emerald-300'],
            ['Client net P&L', money(net), net < 0 ? 'text-rose-300' : 'text-white'],
            ['Clients reporting', String(byClient.length), 'text-white'],
            ['Statements', String(rows.length), 'text-white'],
          ].map(([label, value, style]) => <div className="min-w-0" key={label}>
            <dt className="text-xs text-zinc-400 sm:text-sm">{label}</dt>
            <dd className={'mt-1 break-words text-lg font-semibold tracking-tight tabular-nums sm:text-2xl ' + style}>{value}</dd>
          </div>)}
        </dl>}
      <p className="text-sm leading-relaxed text-zinc-400">Estimates use the rate each client accepted and only count new profit above their previous peak. Losses carry forward across date filters. No payments are collected.</p>
    </div>
    {!invalid && (!rows.length ? <div className={panel + ' p-6 text-center sm:p-10'}>
      <FileSpreadsheet className="mx-auto mb-3 text-emerald-300" size={26} aria-hidden="true" />
      <h3 className="font-semibold">{entries.length ? 'No statements match these filters' : 'No settlements recorded yet'}</h3>
      <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-zinc-400">
        {entries.length ? 'Choose another client or expand the date range.' :
          'After a client accepts their rate, open their account and choose Add settlement to record verified net profit or loss after fees.'}
      </p>
      {client && <button className={action + ' mt-4'} onClick={() => onClient(client)}>Open client account <ArrowUpRight size={16} /></button>}
    </div> : <div className="grid items-start gap-4 lg:grid-cols-2">
      <section aria-label="Monthly commission" className={panel + ' p-4 sm:p-6'}>
        <h3 className="font-semibold">Monthly commission</h3>
        <p className="mt-1 text-sm text-zinc-400">Estimates for months with statements in this view.</p>
        <ul className="mt-3 max-h-[28rem] divide-y divide-zinc-800 overflow-auto">
          {byMonth.map(([key, totals]) => <li key={key} className="py-4 text-sm tabular-nums">
            <div className="flex flex-wrap justify-between gap-2">
              <span className="font-medium">{month.format(new Date(key + '-01T00:00:00Z'))}</span>
              <span className="font-semibold text-emerald-300">{money(totals.estimate)}</span>
            </div>
            <div className="my-2 h-1.5 overflow-hidden rounded-full bg-zinc-800" aria-hidden="true">
              <div className="h-full rounded-full bg-emerald-300" style={{ width: (maximum ? 100 * totals.estimate / maximum : 0) + '%' }} />
            </div>
            <p className="text-xs text-zinc-400">Client net {money(totals.net)} · {totals.count} {totals.count === 1 ? 'statement' : 'statements'}</p>
          </li>)}
        </ul>
      </section>
      <section aria-label="Client breakdown" className={panel + ' p-4 sm:p-6'}>
        <h3 className="font-semibold">Client breakdown</h3>
        <p className="mt-1 text-sm text-zinc-400">Select a client to review their full account.</p>
        <ul className="mt-3 max-h-[28rem] divide-y divide-zinc-800 overflow-auto">
          {byClient.map(([id, totals]) => <li key={id}>
            <button className="flex w-full items-center gap-2 py-4 text-left text-sm tabular-nums enabled:cursor-pointer enabled:hover:bg-zinc-800/40"
              disabled={!names.has(id)} onClick={() => onClient(id)}>
              <span className="grid min-w-0 flex-1 gap-1.5">
                <span className="flex flex-wrap justify-between gap-2">
                  <span className="break-all font-semibold">{name(id)}</span>
                  <span className="font-medium text-emerald-300">{money(totals.estimate)} est.</span>
                </span>
                <span className="text-xs text-zinc-400">Net {money(totals.net)} · {totals.count} {totals.count === 1 ? 'statement' : 'statements'}</span>
              </span>
              <ArrowUpRight size={16} aria-hidden="true" className="shrink-0 text-zinc-400" />
            </button>
          </li>)}
        </ul>
      </section>
    </div>)}
  </section>;
}
