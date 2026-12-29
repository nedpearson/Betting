import { useEffect, useState } from 'react';
import { EXIT_QUOTE_TTL_MS, exitAlertQuote, type AlertSignal } from '../exitAlertQuote';
import { researchWeather } from './PositionExitGuide';
import { positionPlan } from '../positionPlan';
import { positionRisk } from '../portfolioRisk';
import type { PortfolioHolding } from './usePortfolioHoldings';
import type { PortfolioSummary } from '../types';
import type { ReviewInput } from '../weatherExit';
import { portfolioCount } from './portfolioDisplay';

type ExitAlert = {
  id: number; at: string; kind: 'SELL' | 'TRIM' | 'EXIT' | 'FULL' | 'REVIEW'; ticker: string;
  plan?: string; contracts?: number; side: 'YES' | 'NO'; confirmed?: string; win?: number; netBid?: number | null; modelValidated?: boolean;
};
type Signal = AlertSignal & {
  source: string | null; win: number | null; netBid: number | null; exitFee: number | null;
};
export type Monitor = {
  signals: Signal[];
  enabled: boolean; checkedAt: string | null; positions: number; reviews: number; publicKey: string | null; alerts: ExitAlert[];
};

const endpoint = '/api/portfolio?watch=';
const button = 'rounded-md border border-sky-400/40 px-3 py-2 font-medium text-sky-200 disabled:opacity-50';
const supported = () => 'Notification' in window && 'serviceWorker' in navigator && 'PushManager' in window;
const cents = (usd: number) => Number((usd * 100).toFixed(2)) + '¢';
const timestamp = (iso: string) => new Date(iso).toLocaleTimeString('en-US',{ timeZone:'America/Chicago',timeZoneName:'short' });
const valid = (a: ExitAlert) => a && typeof a.ticker === 'string' && ['YES','NO'].includes(a.side) &&
  ['SELL','TRIM','EXIT','FULL','REVIEW'].includes(a.kind) && Number.isFinite(Date.parse(a.at));

// A trigger is a historical event. Only a matching, current snapshot can
// provide a quantity and limit. Never reuse order instructions from an alert.
export function actionableExit(s: Signal, now: number) {
  return !!exitAlertQuote(s,now);
}

function recentCheck(monitor: Monitor|null, now:number) {
  const time = monitor?.checkedAt;
  const age = typeof time === 'string' && /(Z|[+-]\d\d:\d\d)$/.test(time) ? now - Date.parse(time) : NaN;
  return monitor?.enabled === true && age >= 0 && age <= 45000;
}

export function currentAlerts(monitor: Monitor, now: number) {
  if (!recentCheck(monitor,now)) return [];
  return monitor.signals.filter(s => {
    const q = exitAlertQuote(s,now);
    return q && monitor.alerts.some(a => valid(a) && a.ticker === s.ticker && a.side === s.side &&
      a.kind === q.kind && Date.parse(a.at) <= now && now - Date.parse(a.at) < EXIT_QUOTE_TTL_MS);
  });
}

// The account or local bids can change between independent polls. Withhold
// instructions until both snapshots agree on the live risk plan.
export function matchingOffers(signals:Signal[], holdings:PortfolioHolding[], account:PortfolioSummary|null, now:number) {
  if (!signals.some(s=>actionableExit(s,now)) || !account ||
      holdings.length !== account.open_positions_count || !positionRisk(account,now)) return [];
  const plan = positionPlan(holdings,now,'protect');
  return signals.filter(s => {
    const q = exitAlertQuote(s,now);
    if (!q) return false;
    const i = holdings.findIndex(h => h.bet.ticker === s.ticker);
    const h = holdings[i];
    if (!h || h.closed || h.resting || h.bet.side?.toUpperCase() !== s.side || h.bet.contracts !== s.contracts) return false;
    const liquidity = q.kind === 'EXIT' || q.kind === 'FULL';
    const sale = liquidity ? h.offset : plan?.steps[i]?.sale;
    if (!liquidity && (researchWeather(h) || h.settlement?.chance == null || h.exit.pnl == null ||
        !('proceeds' in h.exit) || h.exit.proceeds <= s.contracts*h.settlement.chance)) return false;
    return sale?.type === 'offer' && sale.quantity === q.quantity && sale.sellLimit === q.limit &&
      Math.abs(sale.avgSell-q.avg)<1e-9 && Math.abs(sale.fee-q.exitFee)<1e-9 &&
      sale.at <= now && now-sale.at < EXIT_QUOTE_TTL_MS;
  });
}

function Offer({s,now}: {s:Signal;now:number}) {
  const q = exitAlertQuote(s,now);
  if (!q) return null;
  const label = q.kind === 'TRIM' ? 'Partial exit plan' : q.kind === 'SELL' ? 'Full exit plan'
    : q.kind === 'FULL' ? 'Full exit available' : 'Partial exit available';
  return <>
    <strong>{label} · {s.ticker}</strong>
    {q.kind === 'SELL' || q.kind === 'TRIM'
      ? <p>Sell up to {portfolioCount(q.quantity)} {s.side} contracts at a limit of {cents(q.limit)} or higher.</p>
      : <p>Bids cover {portfolioCount(q.quantity)} {s.side} contracts · Lowest bid {cents(q.limit)}</p>}
    <p>Estimated average {cents(q.avg)} · Estimated sale fee ${q.exitFee.toFixed(4)}.</p>
    {q.quantity < s.contracts && <p>{portfolioCount(s.contracts-q.quantity)} {s.side} contracts would remain.</p>}
    {q.kind === 'SELL' && s.netBid != null && s.win != null && <p>
      Net bid {cents(s.netBid)} vs. {cents(s.win)} expected at settlement ({s.source}).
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
  if (!res.ok || (await res.json())?.ok !== true) throw Error();
}

function BrowserPush({ publicKey }: {publicKey:string|null}) {
  const [sub,setSub] = useState<PushSubscription|null>(null);
  const [changing,setChanging] = useState(false);
  const [test,setTest] = useState<{endpoint:string;nonce:string}|null>(null);
  const busy = changing || !!test;
  const [notice,setNotice] = useState('');
  useEffect(() => {
    if (!supported()) return;
    let active = true;
    navigator.serviceWorker.ready.then(r => r.pushManager.getSubscription()).then(s => {
      if (active) setSub(s);
    }).catch(() => {});
    return () => { active = false; };
  },[]);
  useEffect(() => {
    if (!test) return;
    const run = new AbortController();
    let accepted = false, delivered = false;
    function finish(message:string) {
      if (run.signal.aborted) return;
      run.abort();
      setNotice(message);
      setTest(null);
    }
    const success = 'Test alert delivered to this browser.';
    // A receipt can arrive before the server finishes replying.
    navigator.serviceWorker.addEventListener('message', event => {
      if (event.origin !== location.origin || !event.source || event.source !== navigator.serviceWorker.controller ||
          event.data?.type !== 'my-bets-test-delivered' || event.data.nonce !== test.nonce) return;
      delivered = true;
      if (accepted) finish(success);
    }, {signal:run.signal});
    const failure = 'Could not confirm the test request. Refresh browser alerts and try again later.';
    const timer = setTimeout(() => finish(accepted
      ? 'Test accepted. This browser did not confirm delivery in time.' : failure),35000);
    setNotice('Sending test alert…');
    void (async () => {
      try {
        const res = await fetch(endpoint + 'test-alert', {
          method:'POST', headers:{'Content-Type':'application/json'}, cache:'no-store', credentials:'same-origin',
          body:JSON.stringify(test), signal:AbortSignal.any([run.signal,AbortSignal.timeout(12000)]),
        });
        if (!res.ok || (await res.json())?.ok !== true) throw Error();
        if (run.signal.aborted) return;
        accepted = true;
        if (delivered) finish(success);
        else setNotice('Test accepted. Waiting for this browser…');
      } catch { finish(failure); }
    })();
    return () => { clearTimeout(timer); run.abort(); };
  },[test]);
  if (!supported()) return <p>Web Push is unavailable here. Open this link in your regular browser or the installed app.</p>;
  async function change(enable: boolean) {
    setChanging(true);
    setNotice('');
    try {
      if (!enable && sub) {
        await save('unsubscribe',sub);
        await sub.unsubscribe();
        setSub(null);
        setNotice('Browser alerts disabled on this device.');
      } else if (enable && publicKey) {
        // Never prompt during a poll, reload or background refresh.
        if (Notification.permission !== 'granted' && await Notification.requestPermission() !== 'granted') {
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
    } finally { setChanging(false); }
  }
  return <div className="space-y-2">
    <p className="text-sm font-semibold text-zinc-100">Browser alerts</p>
    <p>Use a private device. Notifications may show the contract, quantity and price on your lock screen.</p>
    {Notification.permission === 'denied' && <p className="text-amber-200">Notifications are blocked. Open site settings next to the address bar, allow notifications and reload.</p>}
    <div className="flex flex-wrap gap-2">
      {publicKey && <button type="button" className={button} disabled={busy} onClick={() => void change(true)}>
        {sub ? 'Refresh browser alerts' : 'Enable browser alerts'}
      </button>}
      {sub && publicKey && <button type="button" className={button} disabled={busy || Notification.permission !== 'granted'}
        onClick={() => setTest({endpoint:sub.endpoint,nonce:crypto.randomUUID()})}>Send test alert</button>}
      {sub && <button type="button" className={button} disabled={busy} onClick={() => void change(false)}>Disable browser alerts</button>}
      {!publicKey && <span>Push service unavailable.</span>}
    </div>
    {notice && <p role="status">{notice}</p>}
  </div>;
}

const withoutRule = (s:string) => s.replace(/ · (MATCH_NO|VALUE|WAIT)$/, '');

// A review never certifies a later quote, even if its prices look identical.
function currentReview(monitor:Monitor|null, ticker:string, side:string, now:number) {
  if (!recentCheck(monitor,now)) return null;
  const s = monitor.signals.find(row => row.ticker===ticker);
  const a = monitor.alerts.find(row => valid(row) && row.ticker===ticker);
  if (s?.modelValidated !== true || a?.modelValidated !== true || !Number.isFinite(s.at) ||
      !(s.at <= now && now-s.at < EXIT_QUOTE_TTL_MS && Number.isFinite(s.closes) && s.closes>now) ||
      s.side!==side || a.side!==side || a.plan!==s.plan || a.contracts!==s.contracts ||
      !Number.isFinite(s.win) || !Number.isFinite(s.netBid) || a.win!==s.win || a.netBid!==s.netBid ||
      !(Date.parse(a.at)>=s.at && Date.parse(a.at)<=now)) return null;
  return a;
}

export function policyReview(monitor:Monitor|null, ticker:string, side:string, contracts:number,
  plan:string, rule:'MATCH_NO'|'VALUE', now:number) {
  if (!['HOLD','PARTIAL','FULL'].includes(plan)) return null;
  const a = currentReview(monitor,ticker,side,now);
  if (!a || a.plan!==plan || a.contracts!==contracts ||
      typeof a.confirmed!=='string' || !a.confirmed.endsWith(' · '+rule)) return null;
  return timestamp(a.at);
}

// Auto-confirmations can attest only to the exact per-contract comparison.
// Never take a stale limit, quantity, or instruction from the alert history.
export function confirmedReview(monitor:Monitor|null, input:ReviewInput, now:number) {
  if (!monitor?.enabled || input.netBid == null) return null;
  const action = input.netBid > input.win ? 'SELL' : 'HOLD';
  const prefix = action + ' · ';
  const message = currentReview(monitor,input.ticker,input.side,now);
  if (!message || message.win !== input.win || message.netBid !== input.netBid ||
      typeof message.confirmed !== 'string' || !message.confirmed.startsWith(prefix) || message.confirmed.length <= prefix.length) return null;
  return { action, at:Date.parse(message.at), why:withoutRule(message.confirmed.slice(prefix.length)) };
}

export function ExitAlerts({monitor,setMonitor,holdings,account}:{
  monitor:Monitor|null;setMonitor:(m:Monitor|null)=>void;holdings:PortfolioHolding[];account:PortfolioSummary|null;
}) {
  const [expanded,setExpanded] = useState(() => new URLSearchParams(location.search).get('alerts') === '1');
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
  const alerts = monitor.alerts.filter(valid).sort((a,b) => Date.parse(b.at)-Date.parse(a.at));
  const active = recentCheck(monitor,now);
  const checked = monitor.signals.filter(s => Number.isFinite(s.at) && s.at <= now && now - s.at < EXIT_QUOTE_TTL_MS && s.closes > now).length;
  const matching = active ? matchingOffers(monitor.signals,holdings,account,now) : [];
  const fresh = currentAlerts({...monitor,signals:matching},now);
  const ongoing = matching.filter(s => !fresh.includes(s));
  return <div className="rounded-xl border border-zinc-800 bg-zinc-900/40 p-3 text-xs leading-relaxed text-zinc-300 [overflow-wrap:anywhere] sm:px-5">
    <div aria-live="polite">
      {fresh.map(s => <div key={s.ticker} className="rounded-lg border border-amber-300/40 bg-amber-300/10 p-2 text-amber-100">
        <Offer s={s} now={now} />
      </div>)}
    </div>
    <details open={expanded} onToggle={e=>setExpanded(e.currentTarget.open)}>
      <summary className="cursor-pointer text-sm font-medium text-sky-200">Exit alerts · {!monitor.enabled ? 'Paused' : active
        ? checked + ' of ' + monitor.positions + ' evaluated at ' + timestamp(monitor.checkedAt) : 'Waiting for a recent check'} · Browser settings</summary>
      <div className="mt-2 space-y-2 rounded-lg border border-zinc-800 p-3">
        <BrowserPush publicKey={monitor.publicKey} />
        <p>Checked every 15 seconds. Research forecasts cannot trigger trade alerts or paid reviews. A liquidity update describes bids only.</p>
        {active && checked < monitor.positions && <p className="text-amber-200">Some positions are waiting for verified data or have an open order.</p>}
        <p>Automatic Astra reviews today · {monitor.reviews} of 3 (Central time).</p>
        {ongoing.map(s => <div key={s.ticker} className="rounded-md bg-zinc-900 p-2"><Offer s={s} now={now} /></div>)}
        {alerts.length > 0 && <div className="border-t border-zinc-800 pt-2">
          <p className="font-medium text-zinc-200">Recent activity · Historical records only</p>
          {alerts.slice(0,10).map(a => <p key={a.id}>{new Date(a.at).toLocaleString('en-US',{timeZone:'America/Chicago',timeZoneName:'short'})} · {a.ticker} · {a.kind==='EXIT'||a.kind==='FULL' ? 'Liquidity update' : 'Model comparison'}</p>)}
        </div>}
      </div>
    </details>
  </div>;
}
