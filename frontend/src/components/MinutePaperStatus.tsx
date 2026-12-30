import { useEffect, useState } from 'react';
import { CITIES, localDay, minuteCities } from '../weatherOdds';

const money = new Intl.NumberFormat('en-US',{style:'currency', currency:'USD', maximumFractionDigits:4});
const states = {
  OK:'Checked', NO_FEED:'No feed', NO_HIGH:'No daily high', NO_QUOTES:'No quotes',
  HOLD:'On hold', NO_DEPTH:'No depth', ERROR:'Check failed',
};
const strategies = {minute:'Model favorite', market:'Market favorite', gap:'3¢+ net edge'};
type Station = {
  city:typeof minuteCities[number]; checkedAt:string; observedAt:string|null;
  state:keyof typeof states; scans:number;
};
type Bot = {name:keyof typeof strategies; filled:number; settled:number; netUsd:number|null};
type Status = {paperOnly:true; stations:Station[]; bots:Bot[]};
const count = (n:number) => Number.isSafeInteger(n) && n >= 0;
const dated = (s:string) => typeof s==='string' && /(Z|[+-]\d\d:\d\d)$/.test(s) && Number.isFinite(Date.parse(s));
function valid(data:Status) {
  return data?.paperOnly===true && Array.isArray(data.stations) && Array.isArray(data.bots) &&
    data.stations.every(s=>s && minuteCities.includes(s.city) && Object.hasOwn(states,s.state) &&
      count(s.scans) && dated(s.checkedAt) && (s.observedAt===null || dated(s.observedAt))) &&
    new Set(data.stations.map(s=>s.city)).size===data.stations.length &&
    data.bots.every(b=>b && Object.hasOwn(strategies,b.name) && count(b.filled) && count(b.settled) &&
      b.settled<=b.filled && (b.netUsd===null || Number.isFinite(b.netUsd))) &&
    new Set(data.bots.map(b=>b.name)).size===data.bots.length;
}

function stationStatus(city:Station['city'], station:Station|undefined, now:number, collectorDelayed:boolean) {
  const code = CITIES[city].station;
  if (!station) return {code, fresh:false, label:'Awaiting first scan', delayed:false, held:false, waiting:false, scan:null};
  const checked = Date.parse(station.checkedAt), age = now - checked;
  const delayed = collectorDelayed || age > 300_000 || age < -2000;
  const at = station.observedAt ? Date.parse(station.observedAt) : NaN;
  const midnight = localDay(CITIES[city],now).day.start;
  const recent = !delayed && at <= now && at <= checked && now-at < (city==='nyc' ? 90 : 20)*60_000;
  // A prior-day report can confirm feed health, never today's high or a tradable forecast.
  const waiting = recent && station.state==='HOLD' && checked>=midnight && at<midnight;
  const fresh = recent && station.state!=='NO_FEED' && station.state!=='ERROR' && at>=midnight;
  const held = fresh && ['NO_QUOTES','HOLD','NO_DEPTH'].includes(station.state);
  const label = delayed ? 'Delayed' : waiting ? 'Reporting · Waiting for today’s first reading' : fresh ? 'Fresh · '+states[station.state] :
    station.state==='ERROR' ? 'Check failed' : 'No fresh feed';
  const scan = age < -2000 ? 'Check time unavailable' : station.scans+(station.scans===1?' scan · ':' scans · ')+
    (age < 60000 ? 'just now' : Math.floor(age/60000)+'m ago');
  return {code, fresh, label, delayed, held, waiting, scan};
}

// WeatherPicks mounts this only on the owner's board. End this session's poll
// on identity change, even if the previous request has already received headers.
export function MinutePaperStatus() {
  const [status,setStatus] = useState<Status|'loading'|'unavailable'|null>('loading');
  useEffect(()=>{
    let request:AbortController|null = null;
    async function poll() {
      if (document.hidden || request) return;
      const run = request = new AbortController();
      try {
        const response = await fetch('/api/portfolio?watch=minute-paper', {
          credentials:'same-origin', cache:'no-store', redirect:'error',
          signal:AbortSignal.any([run.signal,AbortSignal.timeout(12000)]),
        });
        if (run.signal.aborted) return;
        if (response.status===401 || response.status===403) {
          reset();
          window.dispatchEvent(new Event('boi:recheck'));
          return;
        }
        if (!response.ok) throw Error();
        const data:Status = await response.json();
        if (!run.signal.aborted) setStatus(valid(data) ? data : 'unavailable');
      } catch {
        if (!run.signal.aborted) setStatus('unavailable');
      } finally {
        if (request===run) request = null;
      }
    }
    function visible() {
      if (!document.hidden) return void poll();
      request?.abort();
      request = null;
      setStatus('loading');
    }
    function stop() {
      request?.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange',visible);
      window.removeEventListener('boi:identity-changed',reset);
    }
    function reset() { stop(); setStatus(null); }
    const timer = window.setInterval(poll,60_000);
    document.addEventListener('visibilitychange',visible);
    window.addEventListener('boi:identity-changed',reset);
    void poll();
    return stop;
  },[]);
  if (!status) return null;
  if (typeof status==='string') return <p className="text-xs text-slate-400">MinuteTemp paper test · {status==='loading' ? 'Checking…' : 'Status unavailable'}</p>;
  const now = Date.now();
  const collectorDelayed = status.stations.length>0 && !status.stations.some(s=>{
    const age = now-Date.parse(s.checkedAt);
    return age>=-2000 && age<=120_000;
  });
  const rows = minuteCities.map(city=>stationStatus(city,status.stations.find(s=>s.city===city),now,collectorDelayed));
  const delayed = rows.filter(r=>r.delayed).length, holds = rows.filter(r=>r.held).length;
  const waiting = rows.filter(r=>r.waiting).length;
  const fills = status.bots.reduce((sum,b)=>sum+b.filled,0);
  return <details className="rounded-lg bg-slate-950/60 px-3 text-xs tabular-nums [overflow-wrap:anywhere]">
    <summary className="min-h-11 cursor-pointer py-3 text-sky-200">
      <strong className="text-slate-100">MinuteTemp paper test</strong>
      {status.stations.length ? <> · {rows.filter(r=>r.fresh).length}/{rows.length} fresh feeds</> : ' · Awaiting first scan'}
      {waiting>0 && <> · {waiting} awaiting today’s first reading</>}
      {collectorDelayed ? <span className="text-amber-200"> · Collector delayed</span>
        : delayed>0 && <span className="text-amber-200"> · {delayed} delayed</span>}
      {holds>0 && <> · {holds} on market hold</>}
      {status.bots.length>0 && <> · {fills} simulated {fills===1?'fill':'fills'}</>}
    </summary>
    <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
      {rows.map(r=><p key={r.code}><b>{r.code}</b>
        <span className={'block '+(r.fresh?'text-teal-200':r.waiting?'text-sky-200':'text-slate-400')}>{r.label}</span>
        <span className="text-slate-400">{r.scan}</span></p>)}
    </div>
    {status.bots.length>0 && <table aria-label="Simulated MinuteTemp results" className="my-2 w-full text-right">
      <thead className="text-slate-400"><tr><th className="text-left">Strategy</th><th>Fills</th><th>Settled</th><th>Net</th></tr></thead>
      <tbody>{status.bots.map(b=><tr key={b.name}>
        <th scope="row" className="py-1 text-left font-normal">{strategies[b.name]}</th>
        <td>{b.filled}</td><td>{b.settled}</td><td>{b.settled && b.netUsd!==null ? money.format(b.netUsd) : '—'}</td>
      </tr>)}</tbody>
    </table>}
    <p className="pb-2 text-slate-400">Each bot tests the most competitive eligible bracket. At most one simulated contract per station per hour with confirmed depth. Net includes estimated fees and 0.5¢ slippage on settled fills.</p>
    <p className="pb-3 text-slate-400">When today’s two-sided quotes run out late in the day, tomorrow’s test uses only verified station model history, never today’s high.</p>
  </details>;
}
