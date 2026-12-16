import { ContractReview, QuotePercentages } from './ContractReview';
import { MinuteTempPanel } from './MinuteTempPanel';
import { DiscussionDesk } from './DiscussionDesk';
import type {WatchlistActions} from '../types';
import React,{useEffect,useMemo,useRef,useState} from 'react';
import {CloudSun,BookOpen,Layers,RefreshCw} from 'lucide-react';
const CITIES=[['nyc','New York'],['chi','Chicago'],['mia','Miami'],['lax','Los Angeles']];
const field='w-full min-h-11 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100';
const card='rounded-2xl border border-slate-800 bg-slate-950/75 p-4 sm:p-5';
const action='min-h-11 rounded-xl border border-cyan-500/30 bg-cyan-500/10 px-3 py-2 text-sm font-semibold text-cyan-200';
type Mode='Beginner'|'Intermediate'|'Advanced';
type Contract={ticker:string;title:string;yes_sub_title?:string;status:string;close_time?:string;yes_bid?:string;yes_ask?:string;no_bid?:string;no_ask?:string;spread?:string;volume?:string;open_interest?:string;yes_bid_size?:string;yes_ask_size?:string;rules_primary?:string;rules_secondary?:string;metadata_updated?:string};
type EventRow={event_ticker:string;series_ticker:string;title:string;category:string};
const price=(v:unknown)=>typeof v==='string'&&/^\d+(\.\d+)?$/.test(v)&&Number(v)<=1?Number(v).toFixed(4)+' USD':'Unavailable';
const temp=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)?v.toFixed(1)+' °F':'Unavailable';
function age(ts:unknown,now:number){const n=typeof ts==='string'?Date.parse(ts):NaN;return Number.isFinite(n)&&n<=now?(now-n)/60000:null}
async function request(params:Record<string,string>,signal:AbortSignal){
 const r=await fetch('/api/markets?'+new URLSearchParams(params),{cache:'no-store',signal});if(!r.ok)throw Error('Source unavailable');return r.json();
}
function Contracts({rows,mode,watchlist}:{rows:Contract[];mode:Mode;watchlist:WatchlistActions}){
 const [search,setSearch]=useState('');
 const filtered=rows.filter(m=>(m.title+' '+m.ticker+' '+(m.yes_sub_title||'')).toLowerCase().includes(search.toLowerCase()));
 return <section className={card} aria-label="Contract research">
  <h3 className="text-lg font-bold text-white">Contract research</h3>
  <p className="mt-1 text-sm text-slate-400">Exchange snapshots, not independently estimated probabilities. Quote time and execution availability are unverified.</p>
  <input className={field+' mt-3'} aria-label="Filter contracts" placeholder="Filter by title or ticker" value={search} onChange={e=>setSearch(e.target.value)}/>
  <p className="my-2 text-xs text-slate-400">{filtered.length} of {rows.length} returned contracts</p>
  {filtered.map(m=><details className="border-t border-slate-800 py-3" key={m.ticker}><summary className="cursor-pointer break-words font-medium text-white">{m.title} <span className="text-xs text-slate-400">{m.yes_sub_title}</span><QuotePercentages market={m} /></summary>
    <div className="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-2 text-sm">{[['YES bid',m.yes_bid],['YES ask',m.yes_ask],['NO bid',m.no_bid],['NO ask',m.no_ask]].map(([k,v])=><div className="rounded-lg bg-slate-900 p-2" key={k}><p className="text-xs text-slate-400">{k}</p>{price(v)}</div>)}</div>
    <p className="mt-2 text-xs text-slate-400 break-all">{m.ticker} · {m.status||'Status unknown'} · closes {m.close_time||'Unknown'}</p>
    <button type="button" aria-pressed={watchlist.isWatchlisted(m.ticker)} aria-label={(watchlist.isWatchlisted(m.ticker)?'Remove ':'Add ')+m.ticker+(watchlist.isWatchlisted(m.ticker)?' from':' to')+' watchlist'} disabled={watchlist.watchlistLoading} onClick={()=>watchlist.onToggleWatchlist(m.ticker)} className={action+' mt-3 disabled:opacity-50'}>{watchlist.isWatchlisted(m.ticker)?'Saved to my watchlist':'Add to my watchlist'}</button>
    {mode!=='Beginner'&&<p className="mt-2 text-sm text-slate-300">Quoted spread {price(m.spread)} · volume {m.volume??'Unavailable'} · open interest {m.open_interest??'Unavailable'} · YES displayed bid/ask size {m.yes_bid_size??'Unavailable'} / {m.yes_ask_size??'Unavailable'}</p>}
    <ContractReview market={m} />
    <h4 className="mt-3 text-sm font-bold">Exchange settlement rule</h4><p className="whitespace-pre-wrap break-words text-sm text-slate-300">{m.rules_primary||'Rule unavailable.'}</p>
    {m.rules_secondary&&<p className="mt-2 whitespace-pre-wrap text-sm text-slate-300">{m.rules_secondary}</p>}
    {mode==='Advanced'&&<p className="mt-2 text-xs text-slate-400">Market metadata updated {m.metadata_updated||'Unavailable'}; this is not a quote timestamp.</p>}
  </details>)}
  {!filtered.length&&<p role="status" className="text-slate-400">No matching contracts returned.</p>}
 </section>
}
function Learning({mode}:{mode:Mode}){
 return <section className={card} aria-label="Learning center"><h3 className="flex items-center gap-2 text-lg font-bold"><BookOpen className="w-5 h-5 text-cyan-300"/> Learning center</h3>
 <p className="mt-2 text-sm text-slate-300">YES and NO refer to whether the stated event resolves true or false under its exact contract rules. A price is not proof of a probability. A forecast is an estimate, not an observed outcome.</p>
 {mode!=='Beginner'&&<p className="mt-2 text-sm text-slate-300">The bid/ask spread describes quoted transaction friction. Forecast agreement alone does not measure statistical uncertainty; independent holdout data are required.</p>}
 {mode==='Advanced'&&<p className="mt-2 text-sm text-slate-300">Inspect station identifiers, UTC issue and valid times, rounding, provenance, and data coverage. Brier score measures mean squared probability error on resolved binary outcomes; repeated thresholds from one day are correlated.</p>}
 </section>
}
export function ResearchTerminal({initial='weather',watchlist}:{initial?:'weather'|'discover';watchlist:WatchlistActions}){
 const [mode,setMode]=useState<Mode>('Beginner'),[city,setCity]=useState('nyc'),[data,setData]=useState<any>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[now,setNow]=useState(Date.now());
 const [events,setEvents]=useState<EventRow[]>([]),[cursor,setCursor]=useState(''),[category,setCategory]=useState('ALL'),[query,setQuery]=useState(''),[selected,setSelected]=useState(''),[contracts,setContracts]=useState<Contract[]>([]),[contractCursor,setContractCursor]=useState(''),[catalogStamp,setCatalogStamp]=useState(''),[loaded,setLoaded]=useState(false);
 const epoch=useRef(0);const controller=useRef<AbortController|null>(null);
 useEffect(()=>{const t=setInterval(()=>setNow(Date.now()),1000);return()=>{clearInterval(t);controller.current?.abort()}},[]);
 function begin(){controller.current?.abort();const c=new AbortController();controller.current=c;const id=++epoch.current;setError('');setBusy(true);return {c,id}}
 async function loadStation(){
  const {c,id}=begin();setData(null);
  try{const d=await request({view:'station',city},c.signal);if(id===epoch.current){if(d.city?.key!==city||!Array.isArray(d.forecast)||!Array.isArray(d.contracts)||!Array.isArray(d.errors))throw Error('Invalid response');setData(d)}}
  catch{if(id===epoch.current&&!c.signal.aborted)setError('Weather source unavailable; no substitute readings.')}
  finally{if(id===epoch.current)setBusy(false)}
 }
 useEffect(()=>{if(initial==='weather')void loadStation();return()=>{epoch.current++;controller.current?.abort()}},[city,initial]);
 async function loadEvents(more=false){
  const {c,id}=begin();if(!more){setEvents([]);setCursor('');setCategory('ALL');setSelected('');setContracts([]);setContractCursor('');setLoaded(false)}
  try{const d=await request({view:'catalog',cursor:more?cursor:''},c.signal);if(id===epoch.current){if(!Array.isArray(d.events)||typeof d.cursor!=='string')throw Error('Invalid response');setEvents(prev=>[...new Map([...(more?prev:[]),...d.events].map((e:EventRow)=>[e.event_ticker,e])).values()] as EventRow[]);setCursor(d.cursor);setCatalogStamp(d.retrieved);setLoaded(true)}}
  catch{if(id===epoch.current&&!c.signal.aborted)setError('Event discovery unavailable. Previously loaded entries, if any, are snapshots.')}
  finally{if(id===epoch.current)setBusy(false)}
 }
 async function loadContracts(event:string,more=false){
  const {c,id}=begin();setSelected(event);if(!more){setContracts([]);setContractCursor('')}
  try{const d=await request({view:'contracts',event,cursor:more?contractCursor:''},c.signal);if(id===epoch.current){if(!Array.isArray(d.contracts)||typeof d.cursor!=='string')throw Error('Invalid response');setContracts(prev=>[...new Map([...(more?prev:[]),...d.contracts].map((m:Contract)=>[m.ticker,m])).values()] as Contract[]);setContractCursor(d.cursor)}}
  catch{if(id===epoch.current&&!c.signal.aborted)setError('Contract source unavailable; no replacement data.')}
  finally{if(id===epoch.current)setBusy(false)}
 }
 const categories=useMemo(()=>['ALL',...Array.from(new Set(events.map(e=>e.category))).sort()],[events]);
 const visible=events.filter(e=>(category==='ALL'||e.category===category)&&(e.title+' '+e.event_ticker+' '+e.series_ticker).toLowerCase().includes(query.toLowerCase()));
 const obs=data?.observation,obsAge=age(obs?.time,now),snapshotAge=age(data?.retrieved,now);
 const points=Array.isArray(data?.forecast)?data.forecast:[];
 const values=points.map((p:any)=>p.temperature_f).filter((v:unknown)=>typeof v==='number'&&Number.isFinite(v));
 const low=values.length?Math.min(...values):null,high=values.length?Math.max(...values):null;
 return <section className="space-y-4 text-slate-100" aria-label={initial==='weather'?'BridgeBox Weather Terminal':'BridgeBox Discover'}>
  <div className="rounded-3xl border border-cyan-500/30 bg-gradient-to-br from-slate-950 via-slate-900 to-indigo-950 p-5 sm:p-7">
   <p className="text-xs tracking-[.2em] text-cyan-300 font-bold">BRIDGEBOX AI · RESEARCH</p>
   <h2 className="mt-2 flex items-center gap-2 text-2xl sm:text-3xl font-black">{initial==='weather'?<CloudSun className="text-cyan-300"/>:<Layers className="text-cyan-300"/>}{initial==='weather'?'Weather Intelligence Terminal':'Discover markets'}</h2>
   <p className="mt-2 text-sm text-slate-300">Verified source context, transparent limitations and plain-language research. Independent probability certification remains withheld.</p>
   <label className="block mt-4 text-xs text-slate-300">Research depth<select className={field+' mt-1 sm:max-w-xs'} aria-label="Research depth" value={mode} onChange={e=>setMode(e.target.value as Mode)}>{['Beginner','Intermediate','Advanced'].map(x=><option key={x}>{x}</option>)}</select></label>
  </div>
  {error&&<p role="alert" className="rounded-xl border border-amber-500/30 p-3 text-amber-200">{error}</p>}
  {initial==='weather'?<>
   <div className={card}>
    <div className="flex flex-wrap items-end gap-3"><label className="flex-1 text-xs text-slate-300">City<select className={field+' mt-1'} aria-label="City" value={city} onChange={e=>setCity(e.target.value)}>{CITIES.map(([k,n])=><option key={k} value={k}>{n}</option>)}</select></label><button className={action} disabled={busy} onClick={loadStation}><RefreshCw className="inline w-4 h-4 mr-2"/>Refresh</button></div>
    <p role="status" className="mt-3 text-xs text-slate-400">{busy?'Loading NWS and exchange snapshot...':data?'Retrieved '+data.retrieved+(snapshotAge===null||snapshotAge>5?' · STALE / refresh required':''):'No station data loaded.'}</p>
    {data?.errors?.length>0&&<p className="mt-2 text-amber-200 text-sm">Unavailable: {data.errors.join(', ')}</p>}
    <div className="mt-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
     <div className="rounded-2xl border border-cyan-500/20 bg-slate-900 p-4"><p className="text-xs text-slate-400">NWS observation</p><strong className="text-3xl text-cyan-200">{temp(obs?.temperature_f)}</strong><p className="mt-1 text-xs text-slate-400">{obsAge===null?'Freshness unknown':obsAge>90?'STALE · '+Math.floor(obsAge)+' min old':Math.floor(obsAge)+' min old'} · {obs?.time||'No timestamp'}</p></div>
     <div className="rounded-2xl bg-slate-900 p-4"><p className="text-xs text-slate-400">Next 12h sampled range</p><strong className="text-xl">{temp(low)} – {temp(high)}</strong><p className="text-xs text-slate-400 mt-1">Not an official daily high or low.</p></div>
     <div className="rounded-2xl bg-slate-900 p-4"><p className="text-xs text-slate-400">Candidate station</p><strong className="text-xl">{data?.city?.station||'Unavailable'}</strong><p className="text-xs text-slate-400 mt-1">Settlement mapping not certified.</p></div>
    </div>
    {points.length>0&&<div className="mt-4"><h3 className="font-bold">NWS hourly temperature guidance</h3><p className="text-xs text-slate-400">Forecast update: {data.forecast_updated||'Unavailable'}</p><div className="mt-3 grid grid-cols-3 sm:grid-cols-6 lg:grid-cols-12 gap-2">{points.map((p:any,i:number)=><div className="rounded-lg bg-slate-900 p-2 text-center" key={p.time+i}><p className="text-xs text-slate-400">{new Date(p.time).toLocaleTimeString([],{hour:'numeric',minute:'2-digit',timeZone:'UTC'})} UTC</p><p className="text-sm font-bold">{temp(p.temperature_f)}</p></div>)}</div></div>}
    <div className="mt-4 rounded-xl border border-slate-800 p-3">
      <h3 className="font-bold text-cyan-200">Official forecaster discussion (NWS)</h3>
      {data?.discussion?<><p className="text-xs text-slate-400 mt-1">{data.discussion.office} · Issued {data.discussion.issued} · {age(data.discussion.issued,now)===null||age(data.discussion.issued,now)!>720?'STALE or timestamp unverified':'Within 12-hour review window'}</p><details className="mt-2"><summary className="cursor-pointer text-sm">Read meteorologist reasoning, model disagreement and forecast risks</summary><pre className="mt-2 whitespace-pre-wrap break-words max-h-96 overflow-auto text-xs text-slate-300">{data.discussion.text}</pre></details></>:<p className="text-sm text-slate-400">Official discussion unavailable.</p>}
    </div>
    {mode==='Advanced'&&obs&&<p className="mt-3 text-xs text-slate-400">Original measurement: {obs.original_c} °C · QC {obs.quality} · forecast source NWS gridpoint guidance.</p>}
   </div>
   <MinuteTempPanel key={city} city={city} />
   <Contracts rows={data?.contracts||[]} mode={mode} watchlist={watchlist}/>{data?.more_contracts&&<p className="text-xs text-slate-400">Exchange returned a continuation cursor. This weather snapshot is incomplete; use Discover for event-specific pages.</p>}
  </>:<>
   <section className={card}><button className={action} disabled={busy} onClick={()=>loadEvents(false)}>{loaded?'Refresh event catalog':'Load exchange event catalog'}</button><p className="mt-2 text-xs text-slate-400">Categories come from loaded exchange event metadata, not a fixed list. Coverage is page-limited and excludes unqueried event types. {catalogStamp?'Last page retrieved '+catalogStamp:''}</p>
   <div className="grid sm:grid-cols-2 gap-3 mt-3"><label className="text-xs">Category<select className={field+' mt-1'} aria-label="Category" value={category} onChange={e=>setCategory(e.target.value)}>{categories.map(x=><option key={x}>{x}</option>)}</select></label><label className="text-xs">Search loaded events<input className={field+' mt-1'} value={query} onChange={e=>setQuery(e.target.value)}/></label></div>
   <p className="mt-3 text-xs text-slate-400">{visible.length} matching / {events.length} loaded events {busy?'· Loading':''}</p>
   <div className="max-h-[28rem] overflow-auto mt-2 divide-y divide-slate-800">{visible.map(e=><button disabled={busy} onClick={()=>loadContracts(e.event_ticker)} key={e.event_ticker} className="w-full text-left py-3 px-2 hover:bg-slate-900 break-words"><strong className="block text-sm">{e.title}</strong><small className="text-slate-400">{e.category} · {e.event_ticker}</small></button>)}</div>
   {cursor&&<button disabled={busy} className={action+' mt-3'} onClick={()=>loadEvents(true)}>Load next event page</button>}</section>
   {selected&&<><p className="text-sm text-slate-400 break-all">Selected event: {selected}</p><Contracts rows={contracts} mode={mode} watchlist={watchlist}/>{contractCursor&&<button disabled={busy} className={action} onClick={()=>loadContracts(selected,true)}>Load next contract page</button>}</>}
  </>}
  <DiscussionDesk />
  <Learning mode={mode}/>
 </section>
}
