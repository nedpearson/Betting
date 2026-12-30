// Fixed, owner-only service bridge. No provider key, arbitrary URLs or client-supplied auth forwarding.
import { minuteReading, minuteRolloverAt } from '../src/minuteEvidence.js';
import { CITIES, localDay } from '../src/weatherOdds.js';

const BASE='https://weatheredge.bridgebox.ai';
const stations:Record<string,string>={nyc:'KNYC',chi:'KMDW',mia:'KMIA',lax:'KLAX'};
export function weatherRequest(req:any){
 const city=req.query?.city,action=req.query?.action??'snapshot';
 if(typeof city!=='string'||!Object.prototype.hasOwnProperty.call(stations,city)||!['snapshot','audit','ticket'].includes(action))return null;
 if(req.method!==(action==='ticket'?'POST':'GET'))return null;
 if(action==='ticket'){
  const host=req.headers?.host;
  if(typeof host!=='string'||req.headers?.origin!=='https://'+host||!(host==='betting.bridgebox.ai'||host==='betting-bridgebox.vercel.app'||/^betting-bridgebox-[a-z0-9-]+-pearsonprojects\.vercel\.app$/.test(host)))return null;
 }
 return {city,action,station:stations[city],url:BASE+'/api/minutetemp?'+new URLSearchParams({city,action})};
}
export function validWeather(data:any,action:string,station:string){
 if(!data||data.station!==station)return false;
 if(action==='ticket')return typeof data.ticket==='string'&&data.ticket.length>0&&data.ticket.length<8192;
 if(action==='audit')return data.status==='RETROSPECTIVE_NOT_CERTIFIED'&&Array.isArray(data.models)&&Number.isFinite(data.independent_observation_days);
 return data.state==='personal_research'&&Array.isArray(data.models)&&Array.isArray(data.errors)&&typeof data.retrieved==='string'&&Number.isFinite(Date.parse(data.retrieved));
}

// The bridge and the consumer have different clocks. For small positive clock
// skew, use the actual local receipt as the latest possible fetch time. Do not
// shift any observation, forecast, report or older snapshot to a newer time.
function atReceipt(data:any) {
 const received=Date.now();
 const source=typeof data.retrieved==='string' && /(?:Z|[+-]\d\d:\d\d)$/.test(data.retrieved)
   ? Date.parse(data.retrieved) : NaN;
 if (source>received && source-received<=2000)
   return {...data,bridge_retrieved:data.retrieved,retrieved:new Date(received).toISOString()};
 return data;
}
export async function weatherBridge(req:any,res:any){
 res.setHeader('Cache-Control','private, no-store, max-age=0');
 res.setHeader('Referrer-Policy','no-referrer');
 const q=weatherRequest(req);
 if(!q)return res.status(400).json({error:'Invalid weather request'});
 const token=req.headers?.['x-vercel-oidc-token'];
 if(typeof token!=='string'||!token)return res.status(503).json({error:'Production service identity unavailable'});
 try{
  const headers:Record<string,string>={Accept:'application/json','x-vercel-trusted-oidc-idp-token':token};
  if(q.action==='ticket')headers.Origin=BASE;
  const r=await fetch(q.url,{method:req.method,headers,cache:'no-store',redirect:'error',signal:AbortSignal.timeout(20000)});
  if(!r.ok)return res.status(502).json({error:'Private weather service unavailable'});
  const d=await r.json();
  if(!validWeather(d,q.action,q.station))return res.status(502).json({error:'Private weather response not verified'});
  return res.status(200).json(q.action==='snapshot'?atReceipt(d):d);
 }catch{return res.status(502).json({error:'Private weather service unavailable'});}
}

function expired(age:number, now:number) {
 // Rollover grace ends at 90 minutes. Current-day readings include the boundary.
 return age>5400 || (age===5400 && now-age*1000<localDay(CITIES.nyc,now).day.start);
}
export function observationHealth(d:any,now:number){
 const o=d?.observation;
 const time=typeof o?.time==='string'&&/(Z|[+-]\d\d:\d\d)$/.test(o.time)?Date.parse(o.time):NaN;
 const age=Number.isFinite(time)&&time<=now?(now-time)/1000:null;
 const valid=Number.isFinite(o?.temperature_f);
 const current=minuteReading(d,'nyc',now);
 const rollover=!current && minuteRolloverAt(d,'nyc',now);
 const state=!valid||age===null?'DEGRADED':expired(age,now)?'STALE':current||rollover?'CONNECTED':'DEGRADED';
 const last_error=!valid?'Observation unavailable':age===null?'Source timestamp unavailable':
   state==='DEGRADED'?'KNYC snapshot time, station or climate day not verified':null;
 return {state,age_sec:age,last_source_ts:age===null?null:o.time,last_error,
   ...(rollover?{description:'minuteTemp Central Park · awaiting the first observation of the new climate day'}:{})};
}
let healthCache:{at:number;expires:number;row:any}|null=null;
let healthPending:Promise<any>|null=null;
export async function privateWeatherHealth(req:any){
 const now=Date.now();
 const base={name:'weather_minutetemp',description:'minuteTemp Central Park observation (private bridge)',transport:'protected_rest',stale_after_sec:5400,settlement_grade:false,licensing_note:'Subscriber-only REST observation probe. Browser WebSocket health is reported separately in the weather panel.',latency_ms_p50:null,reliability:null,messages_total:0,errors_total:0,last_update_utc:null,last_source_ts:null,age_sec:null,probe_latency_ms:null,last_error:null};
 const token=req.headers?.['x-vercel-oidc-token'];
 if(typeof token!=='string'||!token)return {...base,state:'NOT_CONFIGURED',last_error:'Production service identity unavailable'};
 if(healthCache&&now>=healthCache.at&&now<healthCache.expires){
  const r=healthCache.row,age=r.last_source_ts?(now-Date.parse(r.last_source_ts))/1000:null;
  if(r.state==='CONNECTED'&&age!==null&&expired(age,now))return {...r,age_sec:age,state:'STALE',description:base.description};
  return {...r,age_sec:age};
 }
 if(!healthPending)healthPending=(async()=>{
  let row:any,validUntil=Infinity;
  try{
   const r=await fetch(BASE+'/api/minutetemp?city=nyc&action=snapshot',{headers:{Accept:'application/json','x-vercel-trusted-oidc-idp-token':token},cache:'no-store',redirect:'error',signal:AbortSignal.timeout(8000)});
   if(!r.ok)throw Error('Private weather request failed');
   const d=await r.json();
   if(!validWeather(d,'snapshot','KNYC'))throw Error('Invalid snapshot');
   const snapshot=atReceipt(d),done=Date.now();
   row={...base,...observationHealth(snapshot,done),last_update_utc:new Date(done).toISOString(),probe_latency_ms:done-now,messages_total:1};
   // Keep only telemetry. Re-probe when the snapshot crosses its inclusive
   // ten-minute retrieval limit or the station's standard-time midnight.
   if(row.state==='CONNECTED')validUntil=Math.min(Date.parse(snapshot.retrieved)+600001,localDay(CITIES.nyc,done).day.end);
  }catch{row={...base,state:'DISCONNECTED',last_error:'Private weather probe failed',errors_total:1,probe_latency_ms:Date.now()-now};}
  const at=Date.now();
  healthCache={at,expires:Math.min(at+60000,validUntil),row};return row;
 })().finally(()=>{healthPending=null});
 return healthPending;
}

/** Server-side minuteTemp snapshot for the odds model; null when unavailable. Never throws. */
export async function minuteTempSnapshot(req:any,city:string):Promise<any|null>{
 const station=stations[city],token=req.headers?.['x-vercel-oidc-token'];
 if(!station||typeof token!=='string'||!token)return null;
 try{
  const r=await fetch(BASE+'/api/minutetemp?'+new URLSearchParams({city,action:'snapshot'}),{headers:{Accept:'application/json','x-vercel-trusted-oidc-idp-token':token},cache:'no-store',redirect:'error',signal:AbortSignal.timeout(8000)});
  if(!r.ok)return null;
  const d=await r.json();
  return validWeather(d,'snapshot',station)?atReceipt(d):null;
 }catch{return null}
}
