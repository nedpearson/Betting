import React from 'react';
import type { FeedHealth } from '../types';
import { Database, RefreshCw } from 'lucide-react';
import { AstraReview } from './AstraReview';

// Keep this fixed sample separate from telemetry, private observations and account data.
const accessSample = {
  domain: 'market' as const,
  evidence: ['Synthetic daily high temperature market. The only input is a price midpoint. No settlement rule or independent forecast is supplied.'],
};

function ResearchCoverage({ minuteTemp }: { minuteTemp?: string }) {
  return <section aria-label="Research coverage" className="space-y-3 rounded-2xl border border-zinc-800 bg-[#0c1114] p-4 text-sm leading-relaxed text-zinc-300 sm:p-5">
    <h3 className="text-lg font-semibold text-white">Research coverage</h3>
    <dl className="grid gap-3 sm:grid-cols-3">
      <div>
        <dt className="font-semibold text-cyan-200">Temperature gaps</dt>
        <dd>Find bets compares YES and NO asks with the daily high forecast. A lean needs the model to favor that side. The top five MinuteTemp gaps are ranked by that probability, then by estimated edge after fees and slippage.</dd>
      </div>
      <div>
        <dt className="font-semibold text-white">Research models</dt>
        <dd>Daily high temperatures and hourly Bitcoin price ranges (KXBTC). Estimates are for research and do not place trades.</dd>
      </div>
      <div>
        <dt className="font-semibold text-white">Other categories</dt>
        <dd>Sports, economics and other listed contracts show quotes and rules only. Forecasts are unsupported. Missing rules prevent a full review.</dd>
      </div>
    </dl>
    <div className="border-t border-zinc-800 pt-3">
      <h4 className="font-semibold text-white">Weather stations</h4>
      <p>MinuteTemp and NWS observations · KNYC, KMDW, KMIA, KLAX. NWS observations only · KDEN, KAUS. Forecasts can also use Open-Meteo.</p>
      <p className="mt-1 text-xs text-zinc-400">MinuteTemp REST check · KNYC only · <strong className={minuteTemp === 'CONNECTED' ? 'text-emerald-300' : 'text-amber-200'}>{minuteTemp ?? 'Unavailable'}</strong>. Check each live stream in Weather research.</p>
    </div>
    <p className="text-xs text-zinc-400">Astra access is unconfirmed until a dated reply appears below. This test reviews a synthetic example only.</p>
    <AstraReview title="Access check" input={accessSample}/>
  </section>;
}

interface Props { feeds: FeedHealth[]; onRefresh: () => void; isRefreshing: boolean }
const display=(v:unknown,digits=1)=>typeof v==='number'&&Number.isFinite(v)?v.toFixed(digits):'Unavailable';
export const FeedHealthView:React.FC<Props>=({feeds,onRefresh,isRefreshing})=>{
  const [now,setNow]=React.useState(Date.now());
  React.useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer)},[]);
  const rows=feeds.map(f=>{
    const t=typeof f.last_source_ts==='string' && /(?:Z|[+-]\d\d:\d\d)$/.test(f.last_source_ts)?Date.parse(f.last_source_ts):NaN;
    const age=Number.isFinite(t)&&t<=now?(now-t)/1000:null;
    const invalid=age===null||!Number.isFinite(f.stale_after_sec)||f.stale_after_sec<=0;
    const state=f.state!=='CONNECTED'?f.state:invalid?'DEGRADED':age>f.stale_after_sec?'STALE':'CONNECTED';
    return {...f,age_sec:age,state};
  });
  const fresh=rows.filter(f=>f.state==='CONNECTED').length;
  return <section className="space-y-4 [overflow-wrap:anywhere]" aria-label="External feed registry">
    <div className="bg-[#0c1114] border border-zinc-800 rounded-2xl p-5 flex flex-wrap justify-between gap-4">
      <div><h2 className="text-xl font-bold text-white flex gap-2 items-center"><Database className="w-5 h-5"/> External Feed Registry &amp; Staleness Guard</h2>
      <p className="text-sm text-zinc-400 mt-2">{fresh}/{rows.length} sources with verified fresh timestamps. Connectivity alone is insufficient.</p></div>
      <button onClick={onRefresh} disabled={isRefreshing} className="px-4 py-2 rounded-xl border border-zinc-700 flex items-center gap-2"><RefreshCw className="w-4 h-4"/> Refresh telemetry</button>
    </div>
    <ResearchCoverage minuteTemp={rows.find(f=>f.name==='weather_minutetemp')?.state}/>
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
