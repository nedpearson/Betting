import { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  ArrowUpRight, BarChart3, Bookmark, CirclePause, Clock3, FileText, LogOut,
  Plus, RefreshCw, ShieldCheck, Trash2, Wallet, MessagesSquare, Check,
} from 'lucide-react';
import { memberRequest, type Member } from '../membership';
import { monthKey, summarizeMonths } from '../commission';
import { MemberHelp } from './MemberHelp';
import { kalshiSeriesUrl } from '../marketPresentation';
import { portfolioMoney, portfolioTimestamp } from './portfolioDisplay';

type ClientProps = {user: Member; logout: () => Promise<void>; reload: () => Promise<void>; children?: ReactNode};
type Statement = {
  netCents: number; peakCents: number; commissionCents: number;
  entries: {reference: string; settledAt: string; netCents: number; rateBps: number; commissionCents: number}[];
};
type Connection = {
  connected: boolean;
  portfolio?: {
    syncedAt: string; balanceCents: number | null; portfolioValueCents: number | null;
    partial: boolean; positions: {ticker: string; side: 'yes' | 'no'; quantity: number}[];
  };
};

const panel = 'min-w-0 rounded-2xl border border-zinc-800 bg-[#10171a] p-5 sm:p-6';
const heading = 'flex items-center gap-2 text-lg font-semibold tracking-tight text-white';
const detail = 'text-sm leading-relaxed text-zinc-400';
const button = 'inline-flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-xl px-3 sm:px-4 text-sm font-semibold transition-colors disabled:cursor-default disabled:opacity-50';
const primary = button + ' bg-emerald-300 text-zinc-950 hover:bg-emerald-200';
const secondary = button + ' border border-zinc-700 bg-zinc-900/60 hover:border-zinc-500';
const accent = 'h-5 w-5 shrink-0 text-emerald-300';
const rate = (bps: number) => (bps / 100).toString() + '%';
const money = (cents: number | null) => portfolioMoney(cents === null ? null : cents / 100);

function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = useCallback(async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try { await fn(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Request failed. Please try again.'); }
    finally { setBusy(false); }
  }, []);
  return { busy, run, error: error && <p role="alert" className="mt-3 text-sm text-rose-300">{error}</p> };
}

// Each panel owns its loading and error state. Never persist account data in browser storage.
function usePanel<T>(op: string, refreshDisabled = false) {
  const [data, setData] = useState<T | null>(null);
  const { run, ...state } = useAction();
  const load = useCallback(() => run(async () => {
    setData(null);
    setData(await memberRequest<T>(op));
  }), [op, run]);
  useEffect(() => {
    let current = true;
    queueMicrotask(() => { if (current) void load(); });
    return () => { current = false; };
  }, [load]);
  const refresh = <button type="button" onClick={load} disabled={state.busy || refreshDisabled}
    aria-label={'Refresh ' + op} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-zinc-400 hover:bg-zinc-800 hover:text-white">
    <RefreshCw className={'h-4 w-4 ' + (state.busy ? 'animate-spin' : '')} />
  </button>;
  return { data, setData, run, ...state, refresh };
}

function RevocationNotice() {
  return <p role="alert" className="my-3 text-sm text-amber-300">
    The app removed your link. Kalshi could not confirm revocation. Revoke access in{' '}
    <a href="https://kalshi.com/account/settings" target="_blank" rel="noopener noreferrer" className="underline">Kalshi settings</a>.
  </p>;
}

function Disconnect({ onDone, onBusy }: { onDone?: (revoked: boolean) => void; onBusy?: (busy: boolean) => void }) {
  const [step, setStep] = useState<'idle' | 'confirm' | 'done' | 'unconfirmed'>('idle');
  const { busy, run, error } = useAction();
  function disconnect() {
    onBusy?.(true);
    void run(async () => {
      const result = await memberRequest<{revoked?: boolean}>('disconnect', {});
      setStep(result.revoked === false ? 'unconfirmed' : 'done');
      onDone?.(result.revoked !== false);
    }).finally(() => onBusy?.(false));
  }
  if (step === 'done') return <p role="status" className={detail}>Disconnected from this app.</p>;
  if (step === 'unconfirmed') return <RevocationNotice />;
  return <div className="mt-2 text-sm">
    {step === 'idle' ?
      <button className="min-h-11 text-zinc-400 hover:text-white" onClick={() => setStep('confirm')}>
        {onDone ? 'Disconnect' : 'Disconnect a previous Kalshi link'}
      </button> :
      <>
        <p className={detail}>Disconnect your portfolio from this app? You can also revoke access in{' '}
          <a href="https://kalshi.com/account/settings" target="_blank" rel="noopener noreferrer" className="underline">Kalshi settings</a>.</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button className={secondary + ' text-rose-300'} disabled={busy} onClick={disconnect}>Confirm disconnect</button>
          <button className={button} disabled={busy} onClick={() => setStep('idle')}>Cancel</button>
        </div>
      </>}
    {error}
  </div>;
}

function Access({ user, reload }: Pick<ClientProps, 'user' | 'reload'>) {
  const [consent, setConsent] = useState(false);
  const { run, error, busy } = useAction();
  const pending = user.status === 'pending';
  return <section className={panel + ' mx-auto mt-8 max-w-lg'}>
    {user.status !== 'suspended' && <ol className="mb-6 grid grid-cols-3 gap-2 border-b border-zinc-800 pb-5 text-center text-xs" aria-label="Account setup">
      {['Email verified', 'Admin approval', 'Review terms'].map((step,i) => {
        const current = pending ? 1 : 2;
        return <li key={step} aria-current={i === current ? 'step' : undefined} className={i <= current ? 'text-emerald-200' : 'text-zinc-400'}>
          <span className={'mx-auto mb-2 grid size-7 place-items-center rounded-full ' + (i < current ? 'bg-emerald-300 text-zinc-950' : i === current ? 'border border-emerald-300' : 'border border-zinc-700')}>
            {i < current ? <Check size={15} aria-label="Complete"/> : i+1}
          </span>{step}
        </li>;
      })}
    </ol>}
    {user.status !== 'active' ? <>
      <h2 className={heading}>{pending ? <Clock3 className={accent} /> : <CirclePause className={accent} />}
        {pending ? 'Awaiting approval' : 'Account suspended'}</h2>
      <p className={detail + ' mt-3'}>{pending ? 'Your account is ready for the administrator to review. Check back after approval to see your terms.' :
        'Access is paused. Contact the administrator to review your account.'}</p>
      <button className={secondary + ' mt-5'} disabled={busy} onClick={() => run(reload)}>Check status</button>
    </> : <>
      <h2 className={heading}><ShieldCheck className={accent} />Review commission terms</h2>
      <div className="my-5 border-y border-zinc-800 py-4">
        <strong className="text-3xl font-semibold text-emerald-300">{rate(user.rateBps)}</strong>
        <p className="mt-1 text-sm">of new profit above your previous month-end high</p>
      </div>
      <p className={detail}>Each UTC calendar month, we total the settled gains and losses your administrator records after exchange fees.
        The estimate applies only to the amount by which your cumulative profit exceeds its highest previous month-end value, starting at $0.</p>
      <p className={detail + ' mt-3'}>Losses carry forward until recovered. This rate applies after you accept.
        The first recorded settlement locks that month’s rate. Later losses can reduce the same month’s estimate to zero.</p>
      <p className="mt-3 text-sm text-emerald-200">These are estimates only. Accepting does not authorize a debit. No payments are collected.</p>
      <label className="mt-5 flex cursor-pointer items-center gap-3 text-sm">
        <input type="checkbox" className="h-5 w-5 shrink-0 accent-emerald-300" checked={consent}
          onChange={event => setConsent(event.target.checked)} />I agree to these commission terms.
      </label>
      <button className={primary + ' mt-5 w-full'} disabled={!consent || busy} onClick={() => run(async () => {
        await memberRequest('accept', { version: user.feeVersion });
        await reload();
      })}>Accept terms</button>
    </>}
    {error}
    <Disconnect />
  </section>;
}

function Shortcuts() {
  const { data, setData, busy, error, run, refresh } = usePanel<{tickers: string[]}>('watchlist');
  const [input, setInput] = useState('');
  const update = (ticker: string, save: boolean) => run(async () => {
    if (!/^[A-Z0-9][A-Z0-9._-]{1,99}$/.test(ticker) || (save && !kalshiSeriesUrl(ticker)))
      throw new Error('Enter the full Kalshi contract ticker, including its outcome. For other ticker formats, open the contract from Find bets.');
    const result = await memberRequest<{tickers: string[]}>('watchlist', { ticker, save });
    setData(result);
    if (save) setInput('');
  });
  return <section className={panel} aria-label="My shortcuts">
    <div className="flex items-center justify-between">
      <h2 className={heading}><Bookmark className={accent} />My shortcuts</h2>{refresh}
    </div>
    <p className={detail}>Save a contract here to open it on Kalshi from any device. Confirm its status there.</p>
    <form className="mt-4 flex gap-2" onSubmit={event => {
      event.preventDefault();
      if (data && !busy) void update(input.trim().toUpperCase(), true);
    }}>
      <input value={input} onChange={event => setInput(event.target.value)} maxLength={100} disabled={busy || !data}
        className="min-h-11 min-w-0 flex-1 rounded-xl border border-zinc-700 bg-[#080c0e] px-3 text-base placeholder:text-zinc-500"
        aria-label="Kalshi ticker" placeholder="Kalshi ticker" autoCapitalize="characters" autoCorrect="off" spellCheck={false} required />
      <button disabled={busy || !data || !input.trim()} className={primary}><Plus size={16} />Save</button>
    </form>
    {error}
    {data && <ul className="mt-3 max-h-80 divide-y divide-zinc-800 overflow-y-auto">
      {data.tickers.map(ticker => {
        const url = kalshiSeriesUrl(ticker);
        return <li key={ticker} className="flex items-center justify-between gap-2">
          {url ? <a className="flex min-h-11 min-w-0 items-center gap-2 break-all font-mono text-sm text-emerald-300 hover:underline"
            href={url} target="_blank" rel="noopener noreferrer">{ticker}<ArrowUpRight className="h-4 w-4 shrink-0" /></a> : <span className="break-all">{ticker}</span>}
          <button aria-label={'Remove ' + ticker} disabled={busy} onClick={() => update(ticker, false)}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-800 hover:text-rose-300"><Trash2 size={16} /></button>
        </li>;
      })}
    </ul>}
  </section>;
}

function Portfolio() {
  const [disconnecting, setDisconnecting] = useState(false);
  const { data, setData, busy, error, run, refresh } = usePanel<Connection>('portfolio', disconnecting);
  const [revokeFailed, setRevokeFailed] = useState(false);
  const portfolio = data?.portfolio;
  const connect = () => run(async () => {
    const { url } = await memberRequest<{url: string}>('connect', {});
    if (!url?.startsWith('https://kalshi.com/oauth/authorize?')) throw new Error('Kalshi sign-in is unavailable.');
    window.location.assign(url);
  });
  return <div className="mt-5 border-t border-zinc-800 pt-3">
    <div className="flex items-center justify-between">
      <h3 className="text-sm font-semibold">Read-only sync</h3>{refresh}
    </div>
    {error}
    {revokeFailed && <RevocationNotice />}
    {data?.connected === false ? <>
      <p className={detail}>Authorize on Kalshi to see account balances and positions. This link cannot place orders.</p>
      <button className={secondary + ' mt-4'} disabled={busy} onClick={connect}>Connect Kalshi</button>
    </> : data?.connected && portfolio ? <>
      <p className={detail}>Last synced {portfolioTimestamp(portfolio.syncedAt)}</p>
      <dl className="my-4 grid grid-cols-2 gap-3">
        <Amount label="Cash balance" value={portfolio.balanceCents} />
        <Amount label="Portfolio value" value={portfolio.portfolioValueCents} />
      </dl>
      {portfolio.partial && <p role="status" className="text-sm text-amber-300">Some data is missing. Check Kalshi for your full portfolio.</p>}
      {portfolio.positions.length > 0 ? <ul className="max-h-60 divide-y divide-zinc-800 overflow-y-auto">
        {portfolio.positions.map(({ticker, side, quantity}, i) => <li className="flex justify-between gap-3 py-3 text-sm"
          key={ticker + side + i}><span className="break-all font-mono">{ticker}</span>
          <span className="shrink-0 tabular-nums">{quantity} × {side.toUpperCase()}</span></li>)}
      </ul> : !portfolio.partial && <p className={detail}>No open positions.</p>}
    </> : data?.connected ? <p className={detail}>Portfolio unavailable. Refresh or check Kalshi.</p> : null}
    {data?.connected && <Disconnect onBusy={setDisconnecting} onDone={revoked => {
      setData({connected: false});
      setRevokeFailed(!revoked);
    }} />}
    {error && !data && <Disconnect onBusy={setDisconnecting} />}
  </div>;
}

function KalshiPanel({ syncEnabled }: {syncEnabled: boolean}) {
  return <section className={panel}>
    <h2 className={heading + ' min-h-11'}><Wallet className={accent} />My Kalshi account</h2>
    <p className={detail + ' mt-2'}>These links use the account signed in on Kalshi.</p>
    <div className="mt-4 grid gap-2 min-[360px]:grid-cols-2 sm:flex sm:flex-wrap">
      <a href="https://kalshi.com/portfolio" target="_blank" rel="noopener noreferrer" className={primary + ' max-sm:px-1.5'}>Open portfolio<ArrowUpRight size={16} /></a>
      <a href="https://kalshi.com/account/profile" target="_blank" rel="noopener noreferrer" className={secondary + ' max-sm:px-1.5'}>Kalshi profile<ArrowUpRight size={16} /></a>
    </div>
    {syncEnabled ? <Portfolio /> : <>
      <p className={detail + ' mt-5 border-t border-zinc-800 pt-4'}>Portfolio sync isn’t enabled. Your balances and positions stay on Kalshi.</p>
      <Disconnect />
    </>}
  </section>;
}

function Amount({label, value}: {label: string; value: number | null}) {
  return <div><dt className="text-xs text-zinc-400">{label}</dt>
    <dd className="mt-1 wrap-anywhere text-lg font-semibold tabular-nums">{money(value)}</dd></div>;
}

const monthLabel = (month: string) => new Date(month + '-01T00:00:00Z').toLocaleDateString('en-US', {
  month: 'long', year: 'numeric', timeZone: 'UTC',
});

function MonthlyStatement({data}: {data: Statement}) {
  const key = monthKey(new Date().toISOString());
  const months = summarizeMonths(data.entries);
  const current = months.find(row => row.month === key);
  const previous = months.filter(row => row.month < key).reverse();
  const last = previous[0];
  return <>
    <section aria-label="Provisional monthly estimate" className="my-5 rounded-xl border border-emerald-300/15 bg-emerald-300/5 p-4">
      <h3 className="text-sm font-semibold text-emerald-200">{monthLabel(key)} UTC · Provisional</h3>
      <dl className="mt-3 grid grid-cols-2 gap-4">
        <Amount label="Net settled this month" value={current?.netCents ?? 0} />
        <Amount label="New profit above peak" value={current?.eligibleCents ?? 0} />
        <div className="col-span-full border-t border-emerald-300/15 pt-3">
          <dt className="text-xs text-zinc-300">Estimated commission this month</dt>
          <dd className="mt-1 wrap-anywhere text-3xl font-semibold tabular-nums text-emerald-300">{money(current?.commissionCents ?? 0)}</dd>
        </div>
      </dl>
      <p className={detail + ' mt-2'}>{current
        ? 'Later settlements can raise or lower this estimate. The first recorded settlement locks the rate for the month.'
        : 'No settlements recorded this month.'}</p>
    </section>
    <dl aria-label="Cumulative totals" className="my-5 grid grid-cols-2 gap-4 rounded-xl bg-[#080c0e] p-4">
      <Amount label="Total net settled" value={data.netCents} />
      <Amount label="Prior month-end high" value={last?.closingPeakCents ?? 0} />
      <Amount label="Loss left to recover" value={current?.lossCarryCents ?? last?.lossCarryCents ?? 0} />
      <Amount label="Total estimates including this month" value={data.commissionCents} />
    </dl>
    {previous.length > 0 && <section className="mb-5" aria-label="Monthly history">
      <h3 className="text-sm font-semibold">Previous months · UTC</h3>
      <ul className="mt-2 max-h-64 divide-y divide-zinc-800 overflow-y-auto">
        {previous.map(row => <li key={row.month} className="py-3 text-sm tabular-nums">
          <div className="flex flex-wrap justify-between gap-2">
            <strong>{monthLabel(row.month)}</strong>
            <span className="text-emerald-200">Estimate {money(row.commissionCents)}</span>
          </div>
          <p className="mt-1 text-zinc-400">Net {money(row.netCents)} · New profit above peak {money(row.eligibleCents)}</p>
        </li>)}
      </ul>
    </section>}
    <h3 className="text-sm font-semibold">Settlements · UTC</h3>
    {data.entries.length === 0 ? <p className={detail + ' mt-2'}>No settlements recorded yet.</p> : <>
      <p className={detail + ' mt-1'}>Each adjustment shows the change in that month’s estimate. Add the signed adjustments for the monthly total.</p>
      <ul aria-label="Settlement adjustments" className="mt-2 max-h-96 divide-y divide-zinc-800 overflow-y-auto">
        {data.entries.map(row => <li key={row.reference} className="py-3 text-sm">
          <p className="break-all font-mono">{row.reference}</p>
          <p className="mt-1 text-xs text-zinc-400">{new Date(row.settledAt).toISOString().slice(0, 19).replace('T', ' ')} UTC</p>
          <div className="mt-2 flex flex-wrap justify-between gap-2 tabular-nums">
            <span>Net {money(row.netCents)}</span>
            <span className="text-zinc-300">Adjustment ({rate(row.rateBps)}) {row.commissionCents > 0 ? '+' : ''}{money(row.commissionCents)}</span>
          </div>
        </li>)}
      </ul>
    </>}
  </>;
}

function Ledger({rateBps}: {rateBps: number}) {
  const { data, refresh, error } = usePanel<Statement>('ledger');
  return <section className={panel} aria-label="Commission statement">
    <div className="flex items-center justify-between">
      <h2 className={heading}><FileText className={accent} />Commission statement</h2>{refresh}
    </div>
    <p className={detail}>Your rate is <strong className="text-white">{rate(rateBps)}</strong> of new net settled profit after fees above your highest previous month-end total.
      Losses carry forward until recovered.</p>
    {error}
    {data && <MonthlyStatement data={data} />}
    <p className={detail + ' mt-4 border-t border-zinc-800 pt-4'}>Only settlements recorded by the administrator appear here. These estimates do not authorize debits. No payments are collected.</p>
  </section>;
}

export function ClientPortal(props: ClientProps) {
  const { user, logout, children } = props;
  const { error, busy, run } = useAction();
  const [showMarkets, setShowMarkets] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [callback] = useState(() => new URLSearchParams(window.location.search).get('kalshi'));
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.has('kalshi')) {
      url.searchParams.delete('kalshi');
      history.replaceState(history.state, '', url.pathname + url.search + url.hash);
    }
  }, []);
  const approved = user.status === 'active' && Number.isSafeInteger(user.feeVersion) && user.acceptedVersion === user.feeVersion;
  const canResearch = approved && user.marketEnabled && !!children;
  return <div className="min-h-screen bg-[#080c0e] pb-16 text-zinc-100">
    <header className="border-b border-zinc-800 bg-[#0b1114] px-4 sm:px-6">
      <div className="mx-auto flex min-h-20 max-w-7xl items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-400/15"><BarChart3 className="h-6 w-6 text-emerald-300" /></div>
          <p className="text-xl font-semibold tracking-tight">Betting<span className="ml-2 hidden text-xs font-normal text-zinc-400 sm:inline">by BridgeBox</span></p>
        </div>
        <button type="button" className={secondary} disabled={busy} onClick={() => run(logout)}><LogOut size={16} />Sign out</button>
      </div>
    </header>
    <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6 sm:py-9" key={user.id}>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{helpOpen && user.status !== 'suspended' ? 'Account support' : canResearch && showMarkets ? 'Market research' : 'My account'}</h1>
            {user.status === 'active' && <span className="rounded-full bg-emerald-400/10 px-3 py-1 text-xs font-medium text-emerald-300">Active</span>}
          </div>
          <p className={detail + ' mt-1 break-all'}>{user.username} · {user.email}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canResearch && !helpOpen && <button className={secondary} onClick={() => setShowMarkets(!showMarkets)}>{showMarkets ? 'My account' : 'Market research'}</button>}
          {user.status !== 'suspended' && <button className={secondary} onClick={() => setHelpOpen(!helpOpen)}><MessagesSquare size={16}/>{helpOpen ? 'Back to account' : 'Get help'}</button>}
        </div>
      </div>
      {error}
      {helpOpen && user.status !== 'suspended' ? <MemberHelp/> :
        !approved ? <Access key={user.feeVersion} user={user} reload={props.reload} /> :
        canResearch && showMarkets ? children :
          <>
            {callback === 'failed' && <p role="alert" className="mb-4 text-sm text-amber-300">Kalshi could not verify this connection. Try again from your account.</p>}
            <div className="grid items-start gap-5 lg:grid-cols-2">
              <div className="grid min-w-0 gap-5">
                <KalshiPanel syncEnabled={user.syncEnabled} />
                <Shortcuts />
              </div>
              <Ledger rateBps={user.rateBps} />
            </div>
          </>}
    </main>
  </div>;
}
