import React from 'react';
import type { FeedHealth } from '../types';
import { Database, RefreshCw } from 'lucide-react';
interface Props { feeds: FeedHealth[]; onRefresh: () => void; isRefreshing: boolean }
const display=(v:unknown,digits=1)=>typeof v==='number'&&Number.isFinite(v)?v.toFixed(digits):'Unavailable';
export const FeedHealthView:React.FC<Props>=({feeds,onRefresh,isRefreshing})=>{
  const [now,setNow]=React.useState(Date.now());
  React.useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer)},[]);
  const rows=feeds.map(f=>{
    const t=f.last_source_ts?Date.parse(f.last_source_ts):NaN;
    const age=Number.isFinite(t)&&t<=now?(now-t)/1000:null;
    const state=f.state==='CONNECTED'&&(age===null||age>f.stale_after_sec)?(age===null?'DEGRADED':'STALE'):f.state;
    return {...f,age_sec:age,state};
  });
  const fresh=rows.filter(f=>f.state==='CONNECTED').length;
  return <section className="space-y-4" aria-label="External feed registry">
    <div className="bg-[#0c1114] border border-zinc-800 rounded-2xl p-5 flex flex-wrap justify-between gap-4">
      <div><h2 className="text-xl font-bold text-white flex gap-2 items-center"><Database className="w-5 h-5"/> External Feed Registry &amp; Staleness Guard</h2>
      <p className="text-sm text-zinc-400 mt-2">{fresh}/{rows.length} sources with verified fresh timestamps. Connectivity alone is insufficient.</p></div>
      <button onClick={onRefresh} disabled={isRefreshing} className="px-4 py-2 rounded-xl border border-zinc-700 flex items-center gap-2"><RefreshCw className="w-4 h-4"/> Refresh telemetry</button>
    </div>
    {rows.length===0?<p role="status" className="text-amber-300">Registry unavailable. Freshness cannot be verified. No live readiness claim.</p>:rows.map(f=>
      <article key={f.name} className="bg-[#0c1114] border border-zinc-800 rounded-xl p-4 space-y-2">
        <div className="flex flex-wrap justify-between gap-2"><h3 className="font-bold text-white">{f.description}</h3><span className={f.state==='CONNECTED'?'text-emerald-400':'text-amber-300'}>{f.state}</span></div>
        <p className="text-xs text-zinc-400">{f.name} · {f.transport}</p>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-sm">
          <p>Source age: {display(f.age_sec)} s</p><p>TTL: {f.stale_after_sec} s</p><p>Request latency: {display(f.probe_latency_ms ?? f.latency_ms_p50)} ms</p>
          <p>Source timestamp: {f.last_source_ts || 'Unavailable'}</p><p>Last retrieval: {f.last_update_utc || 'Unavailable'}</p><p>Historical reliability: {typeof f.reliability==='number'?display(f.reliability*100)+'%':'Unavailable'}</p>
        </div>
        <p className="text-xs text-zinc-400">{f.licensing_note}</p><p className="text-xs text-amber-300">{f.last_error || 'No provider error reported.'} {f.settlement_grade?'Settlement source flagged by backend; verify contract terms.':'Not certified as settlement source.'}</p>
      </article>)}
    <p className="text-xs text-zinc-400">This registry observes data quality; it does not certify a model or enable real-money execution.</p>
  </section>;
};
