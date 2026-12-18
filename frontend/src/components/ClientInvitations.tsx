import { useState, type FormEvent } from 'react';
import { ChevronRight, Copy, Link2, Mail, Search, UserPlus } from 'lucide-react';
import { memberRequest, type Invitation } from '../membership';

type Props = {
  invitations: Invitation[];
  creating: boolean;
  onClose: () => void;
  onReload: () => void;
  onClient: (id: string) => void;
  onAdd: () => void;
};
type Offer = Pick<Invitation, 'name' | 'email' | 'rateBps'>;

const panel = 'rounded-2xl border border-zinc-800 bg-[#0c1114] p-4 sm:p-6';
const field = 'block min-h-12 w-full min-w-0 rounded-xl border border-zinc-700 bg-[#080c0e] px-3 text-base text-white focus:border-emerald-300';
const button = 'inline-flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold disabled:opacity-50';
const primary = button + ' bg-emerald-300 text-zinc-950 hover:bg-emerald-200';
const secondary = button + ' border border-zinc-700 text-zinc-200 hover:bg-zinc-800';
const danger = button + ' border border-rose-400/30 text-rose-300 hover:bg-rose-400/10';
const stages = {
  invited: 'Awaiting signup', unverified: 'Awaiting verification', registered: 'Registered',
  revoked: 'Revoked', expired: 'Expired',
};
const rate = (bps: number) => (bps / 100) + '%';
const date = (value: string) => new Date(value).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const failure = (err: unknown) => err instanceof Error ? err.message : 'Refresh invitations and try again.';

// Share only the canonical signup page, even from a preview or admin deep link.
// Local builds stay local for testing. Never copy session data or access tokens.
export function signupLink() {
  const host = window.location;
  return (['localhost','127.0.0.1','[::1]'].includes(host.hostname) ? host.origin : 'https://betting.bridgebox.ai') + '/?signup=1';
}

export function SignupShortcut() {
  const [result,setResult] = useState<'ready'|'copied'|'manual'>('ready');
  async function copy() {
    try {
      await navigator.clipboard.writeText(signupLink());
      setResult('copied');
    } catch {
      setResult('manual');
    }
  }
  return <div className="flex min-w-0 flex-wrap items-center gap-2">
    {result==='manual' && <input className={field + ' sm:max-w-xs'} aria-label="Client signup link" readOnly
      onFocus={event=>event.target.select()} value={signupLink()} />}
    <button className={secondary} onClick={copy}><Link2 size={16}/>Copy signup link</button>
    {result==='copied' && <span role="status" className="text-sm text-emerald-300">Link copied</span>}
  </div>;
}

function CreateInvitation({ initial, onSave, onCancel }: {
  initial?: Offer; onSave: (offer: Offer) => void; onCancel: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const email = String(form.get('email')).trim().toLowerCase();
    const name = String(form.get('name')).trim();
    const parts = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(String(form.get('rate')).trim());
    const rateBps = parts && Number(parts[1]) * 100 + Number((parts[2] || '').padEnd(2, '0'));
    if (!/^[^@\s,;]+@[^@\s,;]+\.[^@\s,;]+$/.test(email)) return setError('Enter a single valid email address.');
    if (rateBps === null || rateBps > 10000) return setError('Enter a rate from 0 to 100 with up to two decimal places.');
    setBusy(true);
    setError('');
    try {
      const offer = { email, name, rateBps };
      await memberRequest('invite', offer);
      onSave(offer);
    } catch (err) {
      setError(failure(err));
      setBusy(false);
    }
  }

  return <section className={panel} aria-labelledby="new-invitation">
    <h2 id="new-invitation" className="text-lg font-semibold">Invite a client</h2>
    <p className="mt-1 text-sm text-zinc-400">Save a seven-day invitation, then share it by email or copy the instructions.</p>
    <form onSubmit={submit} method="post" className="mt-5" autoComplete="off">
      <fieldset disabled={busy} className="grid min-w-0 gap-4 text-sm text-zinc-300 sm:grid-cols-[1.5fr_1fr_1fr]">
        <label className="min-w-0 space-y-2">Client email
          <input className={field + ' mt-2'} name="email" type="email" defaultValue={initial?.email} required maxLength={254} autoCapitalize="none" spellCheck={false} />
        </label>
        <label className="min-w-0">Name (optional)
          <input className={field + ' mt-2'} name="name" defaultValue={initial?.name} maxLength={80} />
        </label>
        <label className="min-w-0">Commission rate (%)
          <input className={field + ' mt-2'} name="rate" inputMode="decimal" defaultValue={initial && initial.rateBps / 100} required aria-describedby="offer-rate" />
        </label>
        <p id="offer-rate" className="col-span-full text-sm leading-relaxed text-zinc-400">
          Enter 0 for free access. Each UTC calendar month, estimates apply only to net settled profit after fees above the client’s highest previous month-end total.
          Losses carry forward. After approval and consent, the first recorded settlement locks that month’s rate. No payments are collected.
        </p>
        {error && <p role="alert" className="col-span-full text-rose-300">{error}</p>}
        <div className="col-span-full flex flex-wrap gap-2">
          <button type="submit" className={primary}><UserPlus size={16} />{busy ? 'Saving…' : 'Create invitation'}</button>
          <button type="button" className={secondary} onClick={onCancel}>Cancel</button>
        </div>
      </fieldset>
    </form>
  </section>;
}

function ShareInvitation({ offer, expiresAt }: { offer: Offer; expiresAt?: string }) {
  const [notice, setNotice] = useState('');
  const [manual, setManual] = useState('');
  // This is a public signup route. Only verification of the address and admin approval can grant access.
  const url = signupLink();
  const body = [
    offer.name ? 'Hi ' + offer.name + ',' : 'Hello,',
    'You’re invited to Betting by BridgeBox. Open ' + url + ' and register with the email address I invited. Choose your own username and private password. Never share your password or verification code.',
    'Verify your email ' + (expiresAt ? 'by ' + new Date(expiresAt).toUTCString() : 'within seven days of the invitation') + ', then sign in with your username or email. I’ll review your account before you can use the dashboard.',
    'You’ll review the terms before continuing. The proposed commission rate is ' + rate(offer.rateBps) + '. Each UTC calendar month, we apply it only to the portion of net settled profit after fees that brings your cumulative profit above its highest previous month-end value. Losses carry forward until recovered. Your first recorded settlement each month fixes that month’s rate.',
    'Commission is an estimate only. Accepting the terms does not authorize a debit. No payments are collected.',
  ].join('\r\n\r\n');
  const mail = 'mailto:' + encodeURIComponent(offer.email).replace('%40', '@') +
    '?subject=' + encodeURIComponent('Your invitation to Betting by BridgeBox') + '&body=' + encodeURIComponent(body);

  async function copy(value: string) {
    setManual('');
    try {
      await navigator.clipboard.writeText(value);
      setNotice(value === url ? 'Signup link copied.' : 'Invitation copied.');
    } catch {
      setManual(value);
      setNotice('Select and copy the text below.');
    }
  }

  return <div className="space-y-3">
    <p className="text-sm leading-relaxed text-zinc-300">
      Your client chooses a private password and verifies the invited email. Review their account in Clients before approving access.
    </p>
    <div className="flex flex-wrap gap-2">
      <a className={primary} href={mail}><Mail size={16} />Draft email</a>
      <button className={secondary} onClick={() => copy(body)}><Copy size={16} />Copy invitation</button>
      <button className={secondary} onClick={() => copy(url)}><Link2 size={16} />Copy signup link</button>
    </div>
    <p className="text-xs text-zinc-400">Send the draft in your email app. The signup link alone grants no access.</p>
    {notice && <p role="status" className="text-sm text-emerald-300">{notice}</p>}
    {manual && <textarea readOnly aria-label="Invitation text" value={manual} rows={manual === url ? 2 : 6}
      onFocus={event => event.target.select()} className={field + ' py-3'} />}
  </div>;
}

function VerificationHelp({ invitation }: { invitation: Invitation }) {
  const [step,setStep] = useState<'idle' | 'confirm' | 'busy' | 'done'>('idle');
  const [error,setError] = useState('');
  async function resend() {
    if (step !== 'confirm') return;
    setError('');
    setStep('busy');
    try {
      await memberRequest('resendVerification',{id:invitation.id});
      setStep('done');
    } catch (err) {
      setError(failure(err));
      setStep('confirm');
    }
  }
  return <div className="space-y-2 rounded-xl border border-amber-300/20 bg-amber-300/5 p-4 text-sm">
    {step==='done' ? <p role="status">Confirmation requested. Ask the client to check their inbox and spam folder, then refresh this page after they verify.</p> : <>
      <p className="text-amber-200">Signup started. Ask the client to check their inbox and spam folder for the confirmation email.</p>
      {step==='idle' ? <button className={secondary} onClick={()=>setStep('confirm')}>Resend verification</button> : <>
        <p className="break-words">Request another confirmation for {invitation.email} only if this client started signup and asked for help.</p>
        {error && <p className="text-rose-300" role="alert">{error}</p>}
        <div className="flex flex-wrap gap-2">
          <button className={primary} disabled={step==='busy'} onClick={resend}>Request confirmation email</button>
          <button className={secondary} disabled={step==='busy'} onClick={()=>{setStep('idle'); setError('');}}>Cancel</button>
        </div>
      </>}
    </>}
  </div>;
}

function RevokeInvitation({ invitation, onSuccess }: { invitation: Invitation; onSuccess: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function revoke() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await memberRequest('revokeInvite', { id: invitation.id });
      onSuccess();
    } catch (err) {
      setError(failure(err));
      setBusy(false);
    }
  }
  return confirm ? <div className="space-y-3 text-sm">
    <p className="break-words text-rose-200">Revoke the offer for {invitation.email}? They can still sign up independently and request approval.</p>
    {error && <p role="alert" className="text-rose-300">{error}</p>}
    <div className="flex flex-wrap gap-2">
      <button className={danger} disabled={busy} onClick={revoke}>{busy ? 'Revoking…' : 'Confirm revocation'}</button>
      <button className={secondary} disabled={busy} onClick={() => { setConfirm(false); setError(''); }}>Cancel</button>
    </div>
  </div> : <button className={danger} onClick={() => setConfirm(true)}>Revoke invitation</button>;
}

export function ClientInvitations({ invitations, creating, onClose, onReload, onClient, onAdd }: Props) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [selected, setSelected] = useState('');
  const [saved, setSaved] = useState<Offer>();
  const [renewal, setRenewal] = useState<Offer>();
  const [notice, setNotice] = useState('');
  const latest = saved && invitations.find(row => row.email === saved.email);
  const current = saved
    ? latest?.id === selected ? undefined : latest
    : invitations.find(row => row.id === selected);
  const offer = current ?? saved;
  const share = !current || current.status === 'invited' || current.status === 'unverified';
  const shown = invitations.filter(row => (filter === 'all' || filter === row.status) &&
    (row.name + ' ' + row.email).toLowerCase().includes(query.trim().toLowerCase()));

  function clear() {
    setSelected('');
    setSaved(undefined);
    setRenewal(undefined);
    setNotice('');
  }
  if (creating) return <CreateInvitation initial={renewal} onCancel={() => { clear(); onClose(); }}
    onSave={result => {
      clear();
      // During a renewal the previous row may still be present until the next fetch.
      setSelected(invitations.find(row => row.email === result.email)?.id ?? '');
      setSaved(result);
      setFilter('all');
      setQuery('');
      setNotice('Invitation saved. No email has been sent.');
      onClose();
      onReload();
    }} />;

  return <>
    {notice && <p role="status" className="text-sm text-emerald-300">{notice}</p>}
    {offer && <section aria-label="Invitation details" className={panel + ' space-y-4 border-emerald-300/25'}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="break-all text-lg font-semibold">{offer.name || offer.email}</h2>
          {offer.name && <p className="break-all text-sm text-zinc-400">{offer.email}</p>}
          <p className="mt-2 text-sm text-emerald-300">
            {rate(offer.rateBps)} proposed {current && ' · ' + stages[current.status]}
            {share && current && ' · Expires ' + date(current.expiresAt)}
          </p>
        </div>
        <button className={secondary} onClick={clear}>Close</button>
      </div>
      {share ? <>
        {current?.status === 'unverified' && <VerificationHelp key={current.id} invitation={current} />}
        <ShareInvitation key={offer.email} offer={offer} expiresAt={current?.expiresAt} />
        {current && <RevokeInvitation key={current.id} invitation={current}
          onSuccess={() => { clear(); setNotice('Invitation revoked.'); onReload(); }} />}
      </> : current?.clientId ? <button className={primary} onClick={() => onClient(current.clientId!)}>Review client <ChevronRight size={16} /></button>
        : <button className={primary} onClick={() => { setRenewal(offer); onAdd(); }}>Invite again</button>}
    </section>}
    <section className={panel} aria-label="Invitation history">
      <h2 className="text-lg font-semibold">Invitation history</h2>
      {invitations.length === 0 ? <div className="mt-4 space-y-3">
        <p className="text-sm text-zinc-400">Invite your first client. After they verify their email, review their account and approve the proposed rate.</p>
        <button className={primary} onClick={onAdd}><UserPlus size={16} />Invite first client</button>
      </div> : <>
        <div className="my-4 grid gap-3 sm:grid-cols-[1fr_14rem]">
          <label className="relative min-w-0"><Search className="absolute left-3 top-4 text-zinc-400" size={16} />
            <input aria-label="Search invitations" type="search" className={field + ' pl-10'} placeholder="Name or email" value={query} onChange={e => setQuery(e.target.value)} />
          </label>
          <select className={field} aria-label="Filter invitations" value={filter} onChange={e => setFilter(e.target.value)}>
            <option value="all">All stages</option>
            {Object.entries(stages).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
        {shown.length === 0 && <p className="text-sm text-zinc-400">No invitations match these filters.</p>}
        {shown.map(row => <button key={row.id} onClick={() => {
          clear();
          setSelected(row.id);
          window.scrollTo(0, 0);
        }} className="flex w-full cursor-pointer items-center gap-3 border-t border-zinc-800 py-4 text-left hover:bg-white/5">
          <span className="grid min-w-0 flex-1 gap-2 text-sm sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-center sm:gap-6">
            <span className="min-w-0 break-all">
              <span className="block font-semibold">{row.name || row.email}</span>
              {row.name && <span className="block text-zinc-400">{row.email}</span>}
            </span>
            <span className={row.status === 'registered' ? 'text-emerald-300' : ['revoked', 'expired'].includes(row.status) ? 'text-zinc-400' : 'text-amber-200'}>{stages[row.status]}</span>
            <span className="tabular-nums text-zinc-400">{rate(row.rateBps)} · {date(row.createdAt)}</span>
          </span>
          <ChevronRight className="shrink-0 text-zinc-500" size={18} />
        </button>)}
      </>}
    </section>
  </>;
}
