import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowLeft, ChevronRight, Mail, RefreshCw, Search, ShieldCheck } from 'lucide-react';
import { memberRequest, type Member } from '../membership';

type Totals = { netCents: number; peakCents: number; commissionCents: number };
type Client = Member & Totals & { acceptedAt: string | null };
type Statement = { reference: string; settledAt: string; netCents: number };
type Ledger = Totals & { entries: (Statement & { rateBps: number; commissionCents: number })[] };
type Operation =
  | { op: 'sendReset' }
  | { op: 'manage'; status: Member['status']; rateBps: number }
  | { op: 'settle'; statement: Statement };

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const usd = (cents: number) => money.format(cents / 100);
const rate = (bps: number) => (bps / 100) + '%';
const utc = (date: string) => new Date(date).toISOString().slice(0, 19).replace('T', ' ') + ' UTC';
const message = (error: unknown) => error instanceof Error ? error.message : 'Request failed. Refresh and try again.';
const panel = 'rounded-2xl border border-zinc-800 bg-[#0c1114]';
const field = 'block w-full min-w-0 min-h-12 rounded-xl border border-zinc-700 bg-[#080c0e] px-3 text-base text-white disabled:opacity-60';
const button = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold disabled:opacity-50 enabled:cursor-pointer';
const primary = button + ' bg-emerald-300 text-zinc-950 enabled:hover:bg-emerald-200';
const secondary = button + ' border border-zinc-700 text-zinc-200 enabled:hover:bg-zinc-800';
const danger = button + ' border border-rose-400/30 text-rose-300 enabled:hover:bg-rose-400/10';
const explanation = 'Commission estimates apply only to net profit above each client’s previous peak. Clients recover losses first. No payments are collected.';

// Parse decimal input as integers, so a cent or basis point cannot be lost to float truncation.
function hundredths(input: string): number | null {
  const match = /^(-?)(\d{1,8})(?:\.(\d{1,2}))?$/.exec(input.trim());
  if (!match) return null;
  return (match[1] ? -1 : 1) * (Number(match[2]) * 100 + Number((match[3] ?? '').padEnd(2, '0')));
}

function Status({ client }: { client: Client }) {
  const style = {
    active: 'bg-emerald-400/10 text-emerald-300',
    pending: 'bg-amber-400/10 text-amber-200',
    suspended: 'bg-rose-400/10 text-rose-300',
  };
  return <span className={'inline-block rounded-full px-2.5 py-1 text-xs font-medium capitalize ' + style[client.status]}>{client.status}</span>;
}

function Metric({ label, value, highlight = false }: { label: string; value: string; highlight?: boolean }) {
  return <div className="min-w-0">
    <p className="text-xs text-zinc-400 sm:text-sm">{label}</p>
    <p className={'mt-1 break-words text-lg font-semibold tracking-tight tabular-nums sm:text-2xl ' + (highlight ? 'text-emerald-300' : 'text-white')}>{value}</p>
  </div>;
}

function Statements({ client, ledger, review }: { client: Client; ledger: Ledger; review: (op: Operation) => void }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const eligible = client.status === 'active' && client.acceptedVersion === client.feeVersion && !!client.acceptedAt;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const reference = String(form.get('reference') ?? '').trim();
    const netCents = hundredths(String(form.get('net') ?? ''));
    const date = new Date(String(form.get('settledAt')) + 'Z');
    const latest = ledger.entries.reduce((value, row) => Math.max(value, Date.parse(row.settledAt)), Date.parse(client.acceptedAt!));
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(reference)) return setError('Use a statement reference with letters, numbers, periods, hyphens, underscores or colons.');
    if (ledger.entries.some(row => row.reference.toLowerCase() === reference.toLowerCase())) return setError('That reference is already recorded.');
    if (netCents === null || Math.abs(netCents) > 1_000_000_000) return setError('Enter a net amount up to $10 million with at most two decimal places.');
    if (!Number.isFinite(date.getTime()) || date.getTime() < latest || date.getTime() > Date.now()) {
      return setError('Use a settlement time from ' + utc(new Date(latest).toISOString()) + ' through now.');
    }
    setError('');
    review({ op: 'settle', statement: { reference, netCents, settledAt: date.toISOString() } });
  }

  return <section className={panel + ' min-w-0 p-4 sm:p-6'} aria-label="Statement ledger">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-lg font-semibold">Statement ledger</h2>
      {eligible && <button className={secondary} onClick={() => { setOpen(!open); setError(''); }}>{open ? 'Cancel entry' : 'Add settlement'}</button>}
    </div>
    <p className="mt-2 text-sm leading-relaxed text-zinc-400">{explanation}</p>
    {!eligible && <p className="mt-4 text-sm text-amber-200">Entries require an active client who has accepted the current rate.</p>}
    {open && eligible && <form onSubmit={submit} className="mt-5 space-y-4 rounded-xl border border-zinc-700 p-3 text-sm text-zinc-300 sm:p-5">
      <p>Use a verified statement. Enter the settled profit or loss for this period after fees, including losses. Exclude open positions, paper trades, deposits and withdrawals.</p>
      <label className="block space-y-2"><span>Unique statement reference</span>
        <input name="reference" autoComplete="off" maxLength={100} className={field} required />
      </label>
      <label className="block space-y-2"><span>Settlement time (UTC)</span>
        <input className={field} type="datetime-local" name="settledAt" step="1" required />
      </label>
      <label className="block space-y-2"><span>Net profit or loss (USD)</span>
        <input className={field} name="net" placeholder="25.00 or -12.50" autoComplete="off" required />
      </label>
      {error && <p role="alert" className="text-rose-300">{error}</p>}
      <button type="submit" className={primary}>Review settlement</button>
    </form>}
    {ledger.entries.length === 0 ? <p className="mt-5 border-t border-zinc-800 pt-5 text-sm text-zinc-400">No settlements recorded.</p>
      : <ul className="mt-4 max-h-[32rem] divide-y divide-zinc-800 overflow-y-auto">
        {[...ledger.entries].sort((a, b) => Date.parse(b.settledAt) - Date.parse(a.settledAt)).map(row =>
          <li key={row.reference} className="py-4 text-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="break-all font-medium">{row.reference}</span>
              <span className="text-xs text-zinc-400">{utc(row.settledAt)}</span>
            </div>
            <div className="mt-2 flex flex-wrap justify-between gap-2 tabular-nums">
              <span className={row.netCents < 0 ? 'text-rose-300' : 'text-zinc-200'}>Net {usd(row.netCents)}</span>
              <span className="text-zinc-300">{rate(row.rateBps)} · Est. commission {usd(row.commissionCents)}</span>
            </div>
          </li>)}
      </ul>}
  </section>;
}

function ClientDetail({ client, refreshed }: { client: Client; refreshed: (message: string) => void }) {
  const [ledger, setLedger] = useState<Ledger | null>(null);
  const [ledgerError, setLedgerError] = useState('');
  const [inputRate, setInputRate] = useState(String(client.rateBps / 100));
  const [operation, setOperation] = useState<Operation | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const bps = hundredths(inputRate);
  const validRate = bps !== null && bps >= 0 && bps <= 10_000;
  const action = client.status === 'active' ? 'Save rate' : client.status === 'pending' ? 'Approve client' : 'Restore access';
  const suspend = operation?.op === 'manage' && operation.status === 'suspended';
  const additionalProfit = operation?.op === 'settle' && ledger
    ? Math.max(0, ledger.netCents + operation.statement.netCents - ledger.peakCents) : 0;

  useEffect(() => {
    let current = true;
    memberRequest<Ledger>('ledger', { id: client.id })
      .then(result => { if (current) setLedger(result); })
      .catch(err => { if (current) setLedgerError(message(err)); });
    return () => { current = false; };
  }, [client.id]);

  function review(value: Operation) {
    setError('');
    setOperation(value);
    dialog.current?.showModal();
  }

  async function confirm() {
    if (!operation || busy) return;
    setBusy(true);
    setError('');
    const id = client.id;
    const version = client.feeVersion;
    try {
      if (operation.op === 'sendReset') {
        await memberRequest('sendReset', { id });
        refreshed('Password reset email requested for ' + client.email + '.');
      } else if (operation.op === 'manage') {
        await memberRequest('manage', { id, version, rateBps: operation.rateBps, status: operation.status });
        refreshed(operation.status === 'active' ? 'Access and commission settings saved.' : 'Access suspended.');
      } else {
        await memberRequest('settle', { id, version, ...operation.statement });
        refreshed('Settlement recorded. No payment was collected.');
      }
    } catch (err) {
      setError(message(err));
      setBusy(false);
    }
  }

  return <>
    <section className={panel + ' p-4 sm:p-6'}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0"><h2 className="break-all text-xl font-semibold">{client.username}</h2>
          <p className="mt-1 break-all text-sm text-zinc-400">{client.email}</p></div>
        <Status client={client} />
      </div>
      <div className="mt-5 grid grid-cols-2 gap-4 border-t border-zinc-800 pt-5 sm:grid-cols-4">
        <Metric label="Current rate" value={rate(client.rateBps)} />
        <Metric label="Net settled" value={usd((ledger ?? client).netCents)} />
        <Metric label="Profit peak" value={usd((ledger ?? client).peakCents)} />
        <Metric label="Est. commission" value={usd((ledger ?? client).commissionCents)} highlight />
      </div>
    </section>
    <div className="grid items-start gap-4 lg:grid-cols-[2fr_3fr]">
      <section className={panel + ' min-w-0 space-y-4 p-4 sm:p-6'}>
        <h2 className="text-lg font-semibold">Access &amp; commission</h2>
        <p className="text-sm text-zinc-400">{client.acceptedVersion === client.feeVersion && client.acceptedAt
          ? 'Rate accepted on ' + utc(client.acceptedAt) + '.'
          : 'The client has yet to accept this rate.'}</p>
        <label className="block space-y-2 text-sm text-zinc-300"><span>Commission rate (%)</span>
          <input className={field} inputMode="decimal" value={inputRate} onChange={e => setInputRate(e.target.value)} aria-invalid={!validRate} />
        </label>
        {!validRate && <p role="alert" className="text-sm text-rose-300">Enter 0 to 100 with up to two decimal places.</p>}
        <p className="text-sm text-zinc-400">The client must accept any new rate before it applies. Earlier entries stay at their original rates.</p>
        <button className={primary + ' w-full'} disabled={!validRate || (client.status === 'active' && bps === client.rateBps)}
          onClick={() => review({ op: 'manage', rateBps: bps!, status: 'active' })}>{action}</button>
        {client.status !== 'suspended' && <button className={danger + ' w-full'}
          onClick={() => review({ op: 'manage', rateBps: client.rateBps, status: 'suspended' })}>Suspend access</button>}
        <div className="border-t border-zinc-800 pt-4">
          <button className={secondary + ' w-full'} onClick={() => review({ op: 'sendReset' })}><Mail size={16} /> Send password reset</button>
          <p className="mt-2 text-xs text-zinc-400">Only the client receives the reset link. Passwords stay private.</p>
        </div>
      </section>
      {ledger ? <Statements client={client} ledger={ledger} review={review} />
        : ledgerError ? <p role="alert" className="text-rose-300">{ledgerError}</p> : <p role="status">Loading statements…</p>}
    </div>
    <dialog ref={dialog} aria-labelledby="client-confirm" className="m-auto w-[min(28rem,92vw)] rounded-2xl border border-zinc-700 bg-[#101619] p-5 text-zinc-100 backdrop:bg-black/75"
      onCancel={event => { if (busy) event.preventDefault(); }}>
      {operation && <div className="space-y-4">
        <h2 id="client-confirm" className="text-xl font-semibold">{operation.op === 'settle' ? 'Confirm settlement' : operation.op === 'sendReset' ? 'Send password reset?' : suspend ? 'Suspend access?' : action + '?'}</h2>
        <p className="break-all text-sm text-zinc-300">{client.username} · {client.email}</p>
        {operation.op === 'settle' ? <>
          <p className="break-all">{operation.statement.reference}</p>
          <p className="text-sm">{utc(operation.statement.settledAt)}<br />Net settled <strong>{usd(operation.statement.netCents)}</strong> · Rate {rate(client.rateBps)}</p>
          <p className="text-sm">New profit above peak {usd(additionalProfit)}<br />Estimated commission <strong>{usd(Math.round(additionalProfit * client.rateBps / 10_000))}</strong></p>
          <p className="text-sm text-amber-200">Confirm you verified the statement and included all losses and fees. This entry is permanent.</p>
        </> : operation.op === 'sendReset' ? <p>The client will receive a private reset link by email.</p>
          : suspend ? <p>This client will lose dashboard access.</p>
          : <p>Set this client’s rate to <strong>{rate(operation.rateBps)}</strong> of new net profit above their previous peak. They must accept the terms to continue.</p>}
        {operation.op === 'manage' && client.acceptedAt && <p className="text-sm text-amber-200">Record any outstanding settlements first. After this change you can only add entries dated from the next acceptance onward.</p>}
        {error && <p role="alert" className="text-rose-300">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button className={secondary} disabled={busy} onClick={() => dialog.current?.close()}>Cancel</button>
          <button className={suspend ? danger : primary} disabled={busy} onClick={confirm}>{busy ? 'Saving…' : operation.op === 'settle' ? 'Record settlement' : operation.op === 'sendReset' ? 'Send reset email' : 'Confirm change'}</button>
        </div>
      </div>}
    </dialog>
  </>;
}

export function ClientAdmin({ onClose }: { onClose: () => void }) {
  const [clients, setClients] = useState<Client[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const active = clients?.find(client => client.id === selected);

  function reload(success = '') {
    setError('');
    setNotice(success);
    setClients(null);
    setRevision(n => n + 1);
  }

  useEffect(() => {
    let current = true;
    memberRequest<{ clients: Client[] }>('clients').then(result => {
      if (current) setClients(result.clients.filter(row => row.role === 'client'));
    }).catch(err => { if (current) setError(message(err)); });
    return () => { current = false; };
  }, [revision]);

  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [selected, revision]);

  const shown = (clients ?? []).filter(row =>
    (filter === 'all' || row.status === filter) && (row.username + ' ' + row.email).toLowerCase().includes(query.trim().toLowerCase())
  );
  const select = (id: string | null) => { setNotice(''); setSelected(id); };
  return <main className="mx-auto max-w-5xl space-y-4 px-4 pb-20 pt-5 sm:px-6 sm:pt-8">
    <div className="flex items-center justify-between gap-3">
      <button className={secondary} onClick={() => selected ? select(null) : onClose()}><ArrowLeft size={16} />{selected ? 'All clients' : 'Dashboard'}</button>
      <button className={button + ' text-zinc-300 hover:bg-zinc-800'} disabled={!clients && !error} onClick={() => reload()}><RefreshCw size={16} />Refresh</button>
    </div>
    <h1 ref={heading} tabIndex={-1} className="flex items-center gap-2 text-2xl font-semibold tracking-tight outline-none"><ShieldCheck className="text-emerald-300" />{selected ? 'Client account' : 'Client management'}</h1>
    {notice && <p role="status" className="break-words text-sm text-emerald-300">{notice}</p>}
    {error ? <p role="alert" className="text-rose-300">{error}</p>
      : !clients ? <p role="status">Loading clients…</p>
      : active ? <ClientDetail key={active.id + ':' + revision} client={active} refreshed={reload} />
      : selected ? <p role="alert">Client account unavailable. Return to all clients to refresh your selection.</p>
      : <>
        <section className={panel + ' grid grid-cols-2 gap-4 p-4 sm:grid-cols-4 sm:p-6'} aria-label="All clients">
          <Metric label="Active clients" value={String(clients.filter(c => c.status === 'active').length)} />
          <Metric label="Awaiting approval" value={String(clients.filter(c => c.status === 'pending').length)} />
          <Metric label="Net settled" value={usd(clients.reduce((n, c) => n + c.netCents, 0))} />
          <Metric label="Est. commission" value={usd(clients.reduce((n, c) => n + c.commissionCents, 0))} highlight />
          <p className="col-span-full text-sm text-zinc-400">{explanation}</p>
        </section>
        <section className={panel + ' p-4 sm:p-6'} aria-label="Client directory">
          <div className="mb-4 grid gap-3 sm:grid-cols-[1fr_12rem]">
            <label className="relative min-w-0"><Search className="absolute left-3 top-4 text-zinc-400" size={16} />
              <input aria-label="Search clients" type="search" className={field + ' pl-10'} placeholder="Username or email" value={query} onChange={e => setQuery(e.target.value)} />
            </label>
            <select aria-label="Filter by status" className={field} value={filter} onChange={e => setFilter(e.target.value)}>
              <option value="all">All statuses</option><option value="pending">Pending</option><option value="active">Active</option><option value="suspended">Suspended</option>
            </select>
          </div>
          {shown.length === 0 && <p className="py-5 text-center text-sm text-zinc-400">{clients.length ? 'No clients match your search.' : 'Clients will appear here after they sign up.'}</p>}
          {shown.map(client => <button key={client.id} onClick={() => select(client.id)}
            className="flex w-full cursor-pointer items-center gap-2 border-t border-zinc-800 py-4 text-left hover:bg-zinc-800/30">
            <span className="grid min-w-0 flex-1 gap-3 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-center sm:gap-6">
              <span className="min-w-0"><span className="block break-all font-semibold">{client.username}</span>
                <span className="block break-all text-sm text-zinc-400">{client.email}</span></span>
              <span><Status client={client} />{client.status === 'active' && client.acceptedVersion !== client.feeVersion &&
                <span className="ml-2 text-xs text-amber-200">Awaiting consent</span>}</span>
              <span className="text-sm tabular-nums sm:text-right">
                <span className="text-zinc-400">{rate(client.rateBps)} rate</span>
                <span className="ml-3 text-emerald-300 sm:ml-0 sm:block">{usd(client.commissionCents)} est.</span>
              </span>
            </span>
            <ChevronRight className="shrink-0 text-zinc-500" size={18} />
          </button>)}
        </section>
      </>}
  </main>;
}
