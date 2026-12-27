import { useEffect, useState } from 'react';
import type { ReviewInput } from '../weatherExit';
import { portfolioCount } from './portfolioDisplay';

type ExitAlert = {
  id: number; at: string; kind: 'SELL' | 'EXIT' | 'FULL' | 'REVIEW'; ticker: string;
  plan?: string; contracts?: number; side: 'YES' | 'NO'; confirmed?: string; win?: number; netBid?: number | null;
};
type Signal = {
  plan?: string;
  ticker: string; side: 'YES' | 'NO'; at: number; closes: number; action: string | null;
  source: string | null; win: number | null; netBid: number | null; exitFee: number | null;
  quantity: number; contracts: number; limit: number | null; avg: number | null;
};
export type Monitor = {
  signals: Signal[];
  enabled: boolean; checkedAt: string | null; positions: number; reviews: number; publicKey: string | null; alerts: ExitAlert[];
};

const endpoint = '/api/portfolio?watch=';
const button = 'rounded-md border border-sky-400/40 px-3 py-2 font-medium text-sky-200 disabled:opacity-50';
const supported = () => 'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window;
const cents = (usd: number) => Number((usd * 100).toFixed(2)) + '¢';
const timestamp = (iso: string) => new Date(iso).toLocaleTimeString('en-US',{ timeZoneName:'short' });
const valid = (a: ExitAlert) => a && typeof a.ticker === 'string' && ['YES','NO'].includes(a.side) &&
  ['SELL','EXIT','FULL','REVIEW'].includes(a.kind) && Number.isFinite(Date.parse(a.at));

// A trigger is a historical event. Only a matching, current snapshot can
// provide a quantity and limit. Never reuse order instructions from an alert.
export function actionableExit(s: Signal, now: number) {
  if (!s || typeof s.ticker !== 'string' || !['YES','NO'].includes(s.side)) return false;
  const ny = s.ticker === 'KXHIGHNY-26DEC26-B46.5' && s.side === 'NO';
  const age = now - s.at;
  return (ny || (s.action === 'SELL' && s.quantity === s.contracts)) &&
    [s.at,s.closes,s.quantity,s.contracts,s.limit,s.avg].every(Number.isFinite) &&
    age >= 0 && age < 34000 && s.closes > now + 1000 &&
    s.quantity > 0 && s.quantity <= s.contracts && Math.abs(s.quantity * 100 - Math.round(s.quantity * 100)) < 1e-6 &&
    s.limit > 0 && s.limit <= s.avg + 1e-9 && s.avg < 1;
}

export function currentAlerts(monitor: Monitor, now: number) {
  const fresh = (monitor.signals || []).filter(s => actionableExit(s, now));
  return fresh.filter(s => monitor.alerts.some(a => valid(a) && a.ticker === s.ticker && a.side === s.side &&
    a.kind !== 'REVIEW' && (a.kind !== 'SELL' || s.action === 'SELL') &&
    Date.parse(a.at) <= now && now - Date.parse(a.at) < 34000));
}

function Offer({s}: {s:Signal}) {
  return <>
    <strong>{s.action === 'SELL' ? 'SELL' : s.quantity === s.contracts ? 'Full exit available' : 'Partial exit available'} · {s.ticker}</strong>
    <p>Sell up to {portfolioCount(s.quantity)} {s.side} contracts at a limit of {cents(s.limit)} or higher.
      Estimated average {cents(s.avg)} before fees.</p>
    {s.action === 'SELL' && s.netBid != null && s.win != null && <p>
      Net bid {cents(s.netBid)} vs. {cents(s.win)} expected at settlement ({s.source}). Estimated fee ${s.exitFee?.toFixed(4)}.
    </p>}
    <p>Checked {timestamp(new Date(s.at).toISOString())}. Verify bids, fees and remaining contracts on Kalshi. Fills can change.</p>
  </>;
}

async function save(watch: 'subscribe'|'unsubscribe', sub: PushSubscription) {
  const res = await fetch(endpoint + watch, {
    method: 'POST', headers: { 'Content-Type':'application/json' }, cache:'no-store',
    credentials:'same-origin', signal:AbortSignal.timeout(12000),
    body: JSON.stringify(watch === 'subscribe' ? {subscription: sub.toJSON()} : {endpoint: sub.endpoint}),
  });
  if (!res.ok) throw Error();
}

function BrowserPush({ publicKey }: {publicKey:string|null}) {
  const [sub,setSub] = useState<PushSubscription|null>(null);
  const [busy,setBusy] = useState(false);
  const [notice,setNotice] = useState('');
  useEffect(() => {
    if (!supported()) return;
    let active = true;
    navigator.serviceWorker.ready.then(r => r.pushManager.getSubscription()).then(s => {
      if (active) setSub(s);
    }).catch(() => {});
    return () => { active = false; };
  },[]);
  if (!supported()) return <p>Web Push is unavailable here. Try a supported browser or the installed app.</p>;
  async function change(enable: boolean) {
    setBusy(true);
    setNotice('');
    try {
      if (!enable && sub) {
        await save('unsubscribe',sub);
        await sub.unsubscribe();
        setSub(null);
        setNotice('Browser alerts disabled on this device.');
      } else if (enable && publicKey) {
        // Never prompt during a poll, reload or background refresh.
        if (await Notification.requestPermission() !== 'granted') {
          setNotice('Allow notifications for this site in your browser settings to receive alerts.');
          return;
        }
        const registration = await navigator.serviceWorker.getRegistration();
        if (!registration?.active) throw Error();
        const existing = await registration.pushManager.getSubscription();
        const next = existing ?? await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:publicKey});
        try { await save('subscribe',next); }
        catch (err) { if (!existing) await next.unsubscribe(); throw err; }
        setSub(next);
        setNotice('Alerts enabled for this browser. Delivery depends on device settings.');
      }
    } catch {
      setNotice('Could not confirm your notification settings. Check this browser’s permissions and try again.');
    } finally { setBusy(false); }
  }
  return <div className="space-y-2">
    <p>Browser alerts may show contract and price details on your lock screen. Enable them only on a private device.</p>
    <div className="flex flex-wrap gap-2">
      {publicKey && <button type="button" className={button} disabled={busy} onClick={() => void change(true)}>
        {sub ? 'Refresh browser alerts' : 'Enable browser alerts'}
      </button>}
      {sub && <button type="button" className={button} disabled={busy} onClick={() => void change(false)}>Disable browser alerts</button>}
      {!publicKey && <span>Push service unavailable.</span>}
    </div>
    {notice && <p role="status">{notice}</p>}
  </div>;
}

const withoutRule = (s:string) => s.replace(/ · (MATCH_NO|VALUE|WAIT)$/, '');

// A policy can survive a price tick. A quote or value comparison cannot.
// Require the latest event decision, unchanged size and a fresh server check.
export function policyReview(monitor:Monitor|null, ticker:string, side:string, contracts:number,
  plan:string, rule:'MATCH_NO'|'VALUE', now:number) {
  if (!monitor?.enabled || !['HOLD','PARTIAL','FULL'].includes(plan)) return null;
  const s = monitor.signals.find(row => row.ticker===ticker);
  if (!s || s.side!==side || s.plan!==plan || s.contracts!==contracts ||
      !(s.at <= now && now-s.at < 34000 && s.closes>now)) return null;
  const a = monitor.alerts.find(row => valid(row) && row.ticker===ticker);
  if (!a || a.side!==side || a.plan!==plan || a.contracts!==contracts ||
      !(Date.parse(a.at)<=now && now-Date.parse(a.at)<86400000) ||
      typeof a.confirmed!=='string' || !a.confirmed.endsWith(' · '+rule)) return null;
  return timestamp(a.at);
}

// Auto-confirmations can attest only to the exact per-contract comparison.
// Never take a stale limit, quantity, or instruction from the alert history.
export function confirmedReview(monitor:Monitor|null, input:ReviewInput, now:number) {
  if (!monitor?.enabled || input.netBid == null) return null;
  const action = input.netBid > input.win ? 'SELL' : 'HOLD';
  const prefix = action + ' · ';
  const message = monitor.alerts.find(a => valid(a) && a.ticker === input.ticker && a.side === input.side &&
    a.win === input.win && a.netBid === input.netBid && typeof a.confirmed === 'string' &&
    a.confirmed.startsWith(prefix) && a.confirmed.length > prefix.length &&
    Date.parse(a.at) <= now && now - Date.parse(a.at) < 150000);
  return message ? { action, at:Date.parse(message.at), why:withoutRule(message.confirmed.slice(prefix.length)) } : null;
}

export function ExitAlerts({monitor,setMonitor}:{monitor:Monitor|null;setMonitor:(m:Monitor|null)=>void}) {
  const [now,setNow] = useState(Date.now);
  const [failed,setFailed] = useState(false);
  useEffect(() => {
    let active: AbortController | null = null;
    async function poll() {
      if (document.hidden || active) return;
      const run = active = new AbortController();
      try {
        const res = await fetch(endpoint + 'status', { credentials:'same-origin', cache:'no-store',
          signal:AbortSignal.any([run.signal,AbortSignal.timeout(12000)]) });
        if (!res.ok) throw Error();
        const data: Monitor = await res.json();
        if (!Array.isArray(data?.alerts) || !Array.isArray(data?.signals) || !Number.isInteger(data.positions) || !Number.isInteger(data.reviews)) throw Error();
        if (run.signal.aborted) return;
        setMonitor(data);
        setNow(Date.now());
        setFailed(false);
      } catch {
        if (!run.signal.aborted) { setMonitor(null); setFailed(true); }
      } finally { if (active === run) active = null; }
    }
    function clear() { active?.abort(); active = null; setMonitor(null); }
    function visible() { if (document.hidden) clear(); else void poll(); }
    const timer = setInterval(poll,15000);
    const clock = setInterval(() => { if (!document.hidden) setNow(Date.now()); },1000);
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('boi:identity-changed', clear);
    void poll();
    return () => {
      active?.abort(); clearInterval(timer); clearInterval(clock);
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('boi:identity-changed', clear);
    };
  },[setMonitor]);
  if (!monitor) return failed ? <p className="px-3 pb-3 text-xs text-amber-200 sm:px-5">Exit monitoring status unavailable.</p> : null;
  const age = now - Date.parse(monitor.checkedAt || '');
  const alerts = monitor.alerts.filter(valid).sort((a,b) => Date.parse(b.at)-Date.parse(a.at));
  const active = monitor.enabled && age >= -5000 && age < 45000;
  const checked = monitor.signals.filter(s => s.action && now - s.at < 34000 && s.closes > now).length;
  const fresh = active ? currentAlerts(monitor,now) : [];
  const ongoing = monitor.signals.filter(s => active && actionableExit(s,now) && !fresh.includes(s));
  return <div className="space-y-2 px-3 pb-3 text-xs leading-relaxed text-zinc-300 sm:px-5">
    <div aria-live="polite">
      {fresh.map(s => <div key={s.ticker} className="rounded-lg border border-amber-300/40 bg-amber-300/10 p-2 text-amber-100">
        <Offer s={s} />
      </div>)}
    </div>
    <details>
      <summary className="cursor-pointer font-medium text-sky-200">Exit alerts · {!monitor.enabled ? 'Paused' : active
        ? checked + ' of ' + monitor.positions + ' evaluated at ' + timestamp(monitor.checkedAt) : 'Waiting for a recent check'} · Browser settings</summary>
      <div className="mt-2 space-y-2 rounded-lg border border-zinc-800 p-3">
        <p>Checks run every 15 seconds. A HOLD changes to SELL when bids for the entire position beat its modeled payout after fees. Orders are manual.</p>
        {active && checked < monitor.positions && <p className="text-amber-200">Some positions are waiting for verified data or have an open order. No SELL alert until verified.</p>}
        <p>Automatic Astra reviews today · {monitor.reviews} of 3 (Central time). The first eligible plan and changes between hold, partial and full exit share this cap with exit alerts.</p>
        {ongoing.map(s => <div key={s.ticker} className="rounded-md bg-zinc-900 p-2"><Offer s={s} /></div>)}
        <BrowserPush publicKey={monitor.publicKey} />
        {alerts.length > 0 && <div className="border-t border-zinc-800 pt-2">
          <p className="font-medium text-zinc-200">Recent activity · Historical alerts require a fresh quote</p>
          {alerts.slice(0,10).map(a => <p key={a.id}>{new Date(a.at).toLocaleString()} · {a.ticker} · {a.kind}
            {typeof a.confirmed === 'string' && a.confirmed && ' · Full position · Astra ' + withoutRule(a.confirmed)}</p>)}
        </div>}
      </div>
    </details>
  </div>;
}
