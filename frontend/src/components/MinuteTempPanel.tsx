import React,{useEffect,useRef,useState} from 'react';
import { displayTemperature, minuteHighCheck, minuteRanks, minuteReading } from '../minuteEvidence';
import { WeatherStudy } from './WeatherStudy';
const btn='min-h-11 rounded-xl border border-cyan-500/30 bg-cyan-500/10 px-3 py-2 text-sm font-semibold text-cyan-200 disabled:opacity-50';
const fmt=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)?v.toFixed(1)+' °F':'Unavailable';
const val=(v:unknown)=>typeof v==='number'&&Number.isFinite(v)?String(v):'Unavailable';
const stationMap:Record<string,string>={nyc:'KNYC',chi:'KMDW',mia:'KMIA',lax:'KLAX'};
async function read(city:string,action:string,signal:AbortSignal){
 const r=await fetch('/api/markets?'+new URLSearchParams({view:'weatheredge',city,action}),{method:action==='ticket'?'POST':'GET',cache:'no-store',signal:AbortSignal.any([signal,AbortSignal.timeout(25000)])});
 if(!r.ok)throw Error('Private weather service unavailable');
 const d=await r.json();if(d.station!==stationMap[city])throw Error('Station mismatch');return d;
}
export function MinuteTempPanel({city}:{city:string}){
 const [enabled,setEnabled]=useState(true),[snapshot,setSnapshot]=useState<any>(null),[audit,setAudit]=useState<any>(null),[auditBusy,setAuditBusy]=useState(false),[status,setStatus]=useState('Connect to load your private minuteTemp feed.'),[auditError,setAuditError]=useState(''),[live,setLive]=useState<any>(null),[now,setNow]=useState(Date.now());
 const auditController=useRef<AbortController|null>(null);
 const [restFailed,setRestFailed]=useState(false);
 const refreshRef=useRef<()=>void>(()=>{});
 useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),10000);return()=>clearInterval(timer)},[]);
 useEffect(()=>{setAudit(null);setAuditError('');setAuditBusy(false);return()=>auditController.current?.abort()},[city,enabled]);
 useEffect(()=>{
  setSnapshot(null);setLive(null);setRestFailed(false);
  if(!enabled){setStatus('Connect to load your private minuteTemp feed.');return}
  const controller=new AbortController();let socket:WebSocket|null=null,retryTimer:ReturnType<typeof setTimeout>|null=null,retries=0,busy=false,lastFetch=0,sequence:number|null=null;
  let watchdog:ReturnType<typeof setTimeout>;
  const watch=(ms:number)=>{clearTimeout(watchdog);watchdog=setTimeout(schedule,ms)};
  const idleMs=(city==='nyc'?90:5)*60000;
  const active=()=>!controller.signal.aborted;
  async function refresh(force=false){
   if(!active()||busy||(!force&&Date.now()-lastFetch<60000))return;
   busy=true;lastFetch=Date.now();
   try{const d=await read(city,'snapshot',controller.signal);if(active()&&d.state==='personal_research'&&Array.isArray(d.models)&&Array.isArray(d.errors)){setSnapshot(d);setRestFailed(false);setNow(Date.now())}else if(active())throw Error('Invalid snapshot')}
   catch{if(active()){setSnapshot(null);setRestFailed(true)}}finally{busy=false}
  }
  refreshRef.current=()=>void refresh(true);
  function schedule(){
   if(!active()||retryTimer!==null)return;
   clearTimeout(watchdog);setLive(null);sequence=null;
   if(socket){socket.onclose=null;socket.onerror=null;socket.close();socket=null}
   const delay=15000*2**Math.min(retries++,3);
   setStatus('Stream disconnected. Retrying in '+delay/1000+' seconds.');
   retryTimer=setTimeout(()=>{retryTimer=null;void connect()},delay);
  }
  async function connect(){
   if(!active())return;
   setStatus('Connecting to the station stream…');
   void refresh();
   try{
    const d=await read(city,'ticket',controller.signal);if(!active())return;if(typeof d.ticket!=='string'||!d.ticket)throw Error('Missing ticket');
    const ws=new WebSocket('wss://api.minutetemp.com/ws/api/1m',['bearer',d.ticket]);socket=ws;
    watch(30000);
    ws.onopen=()=>{if(active()&&socket===ws){ws.send(JSON.stringify({type:'subscribe',stations:[stationMap[city]]}));setStatus('Stream connected. Waiting for station observations.')}};
    ws.onmessage=e=>{
     if(!active()||socket!==ws)return;
     let m:any;try{m=JSON.parse(e.data)}catch{return}
     if(!m||typeof m!=='object')return;
     if(m.type==='error'){schedule();return}
     if(Number.isInteger(m.sequence)){if(sequence!==null&&m.sequence<=sequence)return;sequence=m.sequence}
     if(m.type==='snapshot_complete'){watch(idleMs);setStatus('Stream connected.');return}
     if(m.type==='forecast_updated'&&m.station_id===stationMap[city])void refresh();
     if(m.type==='observation'){
      const at=Date.now(), point={station_id:m.station_id,temperature_f:m.temperature_f,time:m.observed_at,min_f:m.temp_min_f,max_f:m.temp_max_f};
      if(!displayTemperature(null,point,city,at))return;
      setLive((prior:any)=>!prior||Date.parse(point.time)>=Date.parse(prior.time)?point:prior);
      retries=0;watch(idleMs);setNow(at);setStatus('Stream connected.');
     }
    };
    ws.onclose=schedule;ws.onerror=schedule;
   }catch{if(active())schedule()}
  }
  void connect();
  const timer=setInterval(()=>void refresh(),300000);
  return()=>{controller.abort();clearInterval(timer);clearTimeout(watchdog);if(retryTimer)clearTimeout(retryTimer);if(socket){socket.onclose=null;socket.onerror=null;socket.close()}refreshRef.current=()=>{}}
 },[city,enabled]);
 async function runAudit(){
  auditController.current?.abort();const c=new AbortController();auditController.current=c;setAuditBusy(true);setAudit(null);setAuditError('');
  try{const d=await read(city,'audit',c.signal);if(c.signal.aborted)return;if(d.status!=='RETROSPECTIVE_NOT_CERTIFIED'||!Array.isArray(d.models))throw Error('Invalid audit');setAudit(d)}
  catch{if(!c.signal.aborted)setAuditError('Independent historical accuracy audit unavailable.')}
  finally{if(!c.signal.aborted)setAuditBusy(false)}
 }
 const checked=enabled && minuteHighCheck(snapshot,city,now);
 const mismatch=checked && checked.report!==null && checked.report!==checked.rounded;
 const rows=enabled && audit && minuteRanks(snapshot,audit,city,now);
 const obs=snapshot?.observation, current=displayTemperature(snapshot,live,city,now);
 const rest=minuteReading(snapshot,city,now);
 return <section id="minutetemp" aria-label="minuteTemp weather intelligence" className="rounded-2xl border border-cyan-500/30 bg-slate-950/75 p-4 sm:p-5 space-y-3">
 <h3 className="text-lg font-bold text-cyan-200">minuteTemp weather intelligence</h3>
 <p className="text-sm text-slate-300">Private subscriber data for the selected city, directly inside BridgeBox. Station observations and historical model errors do not certify settlement or probability.</p>
 <div className="flex flex-wrap gap-2"><button className={btn} onClick={()=>setEnabled(!enabled)}>{enabled?'Disconnect personal feed':'Connect personal feed'}</button>{enabled&&<button className={btn} onClick={()=>refreshRef.current()}>Refresh forecast snapshot</button>}</div>
 <p role="status" className="text-sm text-slate-300">{status}{status==='Stream connected.'&&!displayTemperature(null,live,city,now)&&' Waiting for a fresh stream observation.'}</p>
 {enabled&&<><div className="grid grid-cols-1 sm:grid-cols-3 gap-2">{[[current?current.source+' temperature':'Current temperature',fmt(current?.temperature_f)],['Provider climate-day high',fmt(checked?.high)],['Provider climate-day low',fmt(checked?obs?.low_f:null)]].map(([k,v])=><div key={k} className="rounded-xl bg-slate-900 p-3"><p className="text-xs text-slate-400">{k}</p><strong className="text-xl">{v}</strong></div>)}</div>
 <p className="text-xs text-slate-400">{current ? current.time+' · '+Math.floor((now-Date.parse(current.time))/60000)+' min old' : 'No fresh station temperature'} · reported climate day {obs?.day||'Unavailable'}
 {current?.source==='Stream'&&<> · observation precision {fmt(live.min_f)} to {fmt(live.max_f)}</>}</p>
 {snapshot&&<div className={'rounded-xl border p-3 text-sm '+(mismatch?'border-amber-400/50 bg-amber-400/10 text-amber-100':'border-slate-700 text-slate-300')}>
   {!checked?'Current high unavailable. Check the station, climate day and reading time.':
     checked.report===null?'No same-day CLI or DSM high available for comparison.':
     <><strong>{mismatch?'High needs review':'Rounded highs agree'} · {stationMap[city]}</strong>
     <p>MinuteTemp {fmt(checked.high)} rounds to {checked.rounded}°F. {checked.source} shows {checked.report}°F so far.
       {mismatch?' These readings may land in different brackets.':''} The final settlement is pending.</p></>}
 </div>}
 {!snapshot&&<p className="text-xs text-slate-400">{restFailed?'REST snapshot unavailable. Automatic refresh will retry.':'Checking REST snapshot…'}</p>}{snapshot&&<><p className="text-xs text-slate-400">REST snapshot retrieved {snapshot.retrieved} · {rest ? fmt(rest.temperature_f)+' at '+rest.time : 'No fresh REST observation'}. {snapshot.errors.length?'Unavailable: '+snapshot.errors.join(', '):''}</p>
 <details open><summary className="font-bold cursor-pointer">Forecast models · {snapshot.models.length} returned</summary><p className="text-xs text-slate-400 mt-1">Next 12-hour sampled temperatures, not daily high/low forecasts. Fetched time is not model issuance time.</p><div className="max-h-80 overflow-auto divide-y divide-slate-800">{snapshot.models.map((m:any,i:number)=><div className="py-2 text-sm break-words" key={m.id+i}><strong>{m.id}</strong><p>{fmt(m.sample_low_f)} to {fmt(m.sample_high_f)} · {val(m.points)} points</p><p className="text-xs text-slate-400">Fetched {m.fetched||'Unavailable'}</p></div>)}</div></details>
 <details><summary className="font-bold cursor-pointer">Provider historical accuracy · {(snapshot.scores||[]).length} models</summary><p className="text-xs text-slate-400">Day-ahead provider metrics, not independently certified.</p>{(snapshot.scores||[]).map((m:any,i:number)=><p className="text-sm py-1 break-words" key={i}>{m.model} · MAE {fmt(m.high_mae)} · bias {fmt(m.high_bias)} · {val(m.days)} days</p>)}</details>
 <details><summary className="font-bold cursor-pointer">Weather events and reports</summary>{(snapshot.events||[]).map((e:any,i:number)=><p className="text-sm py-1" key={i}>{e.name}: {e.summary} · {e.confirmed||'Unknown time'}</p>)}{(snapshot.reports||[]).map((r:any,i:number)=><p className="text-sm py-1" key={i}>{r.type} · {r.date} · high {fmt(r.max_f)} · issued {r.issued||'Unknown'}</p>)}{!(snapshot.events||[]).length&&!(snapshot.reports||[]).length&&<p className="text-sm text-slate-400">No events or reports returned.</p>}</details></>}
 </>}
 {enabled&&<div id="mt-audit" className="border-t border-slate-800 pt-3 space-y-2"><h4 className="font-bold">Independent historical accuracy</h4><button className={btn} disabled={auditBusy} onClick={runAudit}>{auditBusy?'Checking NOAA evidence…':'Run 30-day accuracy audit'}</button>{auditError&&<p role="alert" className="text-amber-300">{auditError}</p>}
 {audit&&audit.station===stationMap[city]&&<>
   <p className="text-xs text-slate-400">{audit.station} / NOAA {audit.noaa_station} · {val(audit.independent_observation_days)} independent days · {audit.start} to {audit.end}</p>
   <p className="text-sm text-amber-200">Retrospective only. This check cannot certify a betting probability.</p>
   {rows?.length?<MinuteRankTable rows={rows}/>:<p className="text-xs text-slate-400">No verified model pairs for the current station and 30-day window.</p>}
   <details><summary className="cursor-pointer py-2 text-sm font-semibold">All audit records · {audit.models.length}</summary>
   <div className="max-h-80 overflow-auto divide-y divide-slate-800">{audit.models.map((m:any,i:number)=><p className="py-2 text-sm break-words" key={i}>{m?.model} · {val(m?.matched_days)}/{val(m?.provider_days)} matched · MAE {fmt(m?.mae_f)} · bias {fmt(m?.bias_f)} · conflicts {val(m?.conflicting_rows)}</p>)}</div></details>
 </>}</div>}
 {enabled && stationMap[city] && <WeatherStudy key={city} city={city} station={stationMap[city]} />}
 </section>
}

function MinuteRankTable({rows}:{rows:NonNullable<ReturnType<typeof minuteRanks>>}) {
 const error=(v:number)=>v.toFixed(2)+'°F';
 return <div className="space-y-2">
   <h5 className="font-semibold text-cyan-200">Day-ahead high error · {rows.length} models checked</h5>
   <p className="text-xs text-slate-300">Lower mean absolute error is better. The NOAA column uses matched days only. Sample sizes and dates can differ across columns and models.</p>
   <div className="max-h-96 overflow-auto">
     <table aria-label="MinuteTemp and NOAA high errors" className="w-full table-fixed text-xs tabular-nums">
       <thead className="sticky top-0 bg-slate-900 text-slate-300">
         <tr><th className="w-2/5 py-2 text-left">Model</th><th>MinuteTemp</th><th>NOAA check</th></tr>
       </thead>
       <tbody>{rows.map(r=><tr key={r.label} className="border-b border-slate-800">
         <th scope="row" className="break-words py-2 text-left font-medium">{r.label}
           <span className="block font-normal text-slate-400">{r.unmatched} unmatched · {r.conflicts??'—'} conflicts</span></th>
         <td className="text-center">{r.provider?<>{error(r.provider.mae)}<span className="block text-slate-400">{r.provider.days} days</span></>:'—'}</td>
         <td className="text-center text-cyan-100">{error(r.mae)}<span className="block text-slate-400">{r.days} days</span>
           {r.bias!==null&&<span className="block text-slate-400">Bias {error(r.bias)}</span>}</td>
       </tr>)}</tbody>
     </table>
   </div>
 </div>
}
