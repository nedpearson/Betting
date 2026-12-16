import { requireAuth } from './_auth.js';
import { privateWeatherHealth } from './_weatheredge.js';
import { researchTelemetry } from './_research.js';
import { tryProxyToBackend } from './_backend.js';

type Probe = {name:string; description:string; ttl:number; url?:string; extract?:(data:any)=>{valid:boolean; ts?:string}; note:string; transport?:string};
const registry: Probe[] = [
  {name:'kalshi_rest',description:'Kalshi exchange status (connectivity only)',ttl:60,url:'https://api.elections.kalshi.com/trade-api/v2/exchange/status',extract:d=>({valid:typeof d?.exchange_active==='boolean'}),note:'Exchange status is not a quote timestamp.'},
  {name:'crypto_coinbase',description:'Coinbase BTC spot ticker',ttl:30,url:'https://api.exchange.coinbase.com/products/BTC-USD/ticker',extract:d=>({valid:typeof d?.price==='string'&&Number.isFinite(Number(d.price))&&Number(d.price)>0,ts:d?.time}),note:'Public spot reference; not independently verified for settlement.'},
  {name:'weather_noaa',description:'NWS Central Park station observation',ttl:5400,url:'https://api.weather.gov/stations/KNYC/observations/latest',extract:d=>({valid:typeof d?.properties?.temperature?.value==='number'&&d.properties.temperature.unitCode==='wmoUnit:degC',ts:d?.properties?.timestamp}),note:'Observation only; contract settlement source must be checked.'},
  {name:'weather_openmeteo',description:'Open-Meteo forecast API',ttl:1800,url:'https://api.open-meteo.com/v1/forecast?latitude=40.78&longitude=-73.97&hourly=temperature_2m&forecast_days=1',extract:d=>({valid:Array.isArray(d?.hourly?.time)&&d.hourly.time.length>0&&Array.isArray(d?.hourly?.temperature_2m)}),note:'Forecast valid times do not establish model issuance freshness.'},
  {name:'weather_minutetemp',description:'minuteTemp (private WeatherEdge workspace)',ttl:90,note:'Separate protected service; not probed by Betting OS. No licensed data copied.'},
  {name:'kalshi_ws',description:'Kalshi streaming book worker',ttl:15,note:'Requires persistent worker telemetry.',transport:'ws'},
  {name:'economic_fred',description:'FRED economic indicators',ttl:86400,note:'Requires verified configured data source and publication schedule.'},
  {name:'sports_live',description:'Sports event feed',ttl:60,note:'No independently verified active ingestion.'},
  {name:'news_verified',description:'Verified news feed',ttl:300,note:'No independently verified active ingestion.'}
];
export function sourceAge(ts:unknown, now:number):number|null {
  if(typeof ts!=='string'||!/(Z|[+-]\d\d:\d\d)$/.test(ts))return null;
  const age=(now-Date.parse(ts))/1000;
  return Number.isFinite(age)&&age>=0?age:null;
}
export function classify(ok:boolean, age:number|null, ttl:number):string {
  return !ok?'DISCONNECTED':age===null?'DEGRADED':age>ttl?'STALE':'CONNECTED';
}
async function check(p:Probe){
  const row={name:p.name,description:p.description,transport:p.transport??'rest_probe',stale_after_sec:p.ttl,licensing_note:p.note,settlement_grade:false,
    state:'NOT_CONFIGURED',age_sec:null as number|null,last_update_utc:null as string|null,last_source_ts:null as string|null,latency_ms_p50:null,
    probe_latency_ms:null as number|null,reliability:null,messages_total:0,errors_total:0,last_error:null as string|null};
  if(!p.url||!p.extract)return row;
  const start=Date.now();
  try{
    const res=await fetch(p.url,{headers:{'User-Agent':'BettingIntelligenceOS research telemetry','Accept':'application/json'},signal:AbortSignal.timeout(4500),redirect:'error',cache:'no-store'});
    if(!res.ok)throw Error('HTTP '+res.status);
    const evidence=p.extract(await res.json());
    if(!evidence.valid)throw Error('Invalid provider payload');
    const now=Date.now(), age=sourceAge(evidence.ts,now);
    return {...row,state:classify(true,age,p.ttl),age_sec:age,last_update_utc:new Date(now).toISOString(),last_source_ts:age===null?null:evidence.ts??null,
      probe_latency_ms:now-start,messages_total:1,last_error:age===null?'Source timestamp unavailable; freshness not verified':null};
  }catch(e){return {...row,state:'DISCONNECTED',probe_latency_ms:Date.now()-start,errors_total:1,last_error:e instanceof Error&&/^HTTP \d+$/.test(e.message)?e.message:'Provider probe failed'}}
}
let cached:{at:number;feeds:Awaited<ReturnType<typeof check>>[]}|null=null;
let pending:Promise<Awaited<ReturnType<typeof check>>[]>|null=null;
async function publicRegistry(){
  if(cached&&Date.now()-cached.at<15000)return cached.feeds;
  if(!pending)pending=Promise.all(registry.map(check)).then(feeds=>{cached={at:Date.now(),feeds};return feeds}).finally(()=>{pending=null});
  return pending;
}
export default async function handler(req:any,res:any){
  const user = await requireAuth(req, res);
  if (!user) return;
  res.setHeader('Cache-Control','private, no-store');
  if(req.method!=='GET')return res.status(405).json({error:'Method not allowed'});
  const [worker,weather]=await Promise.all([researchTelemetry(),privateWeatherHealth(req,user.role==='owner')]); if(worker) return res.status(200).json({status:'research_telemetry',feeds:[...worker.feeds.filter((f:any)=>f.name!=='weather_minutetemp'),weather],worker_verified:true,utc_time:worker.last_cycle});
  const backend=await tryProxyToBackend('/api/health');
  const rows=await publicRegistry();
  const merged=new Map(rows.map(f=>[f.name,{...f}]));
  if(backend.proxied&&Array.isArray(backend.data?.feeds)){
    for(const f of backend.data.feeds){
      if(typeof f?.name!=='string')continue;
      const age=sourceAge(f.last_source_ts,Date.now());
      // A worker heartbeat or a completed HTTP request is not a source timestamp.
      const state=f.state==='NOT_CONFIGURED'||f.state==='DISCONNECTED'?f.state:
        f.state==='STALE'||(age!==null&&age>Number(f.stale_after_sec))?'STALE':age===null||f.state==='DEGRADED'?'DEGRADED':'CONNECTED';
      merged.set(f.name,{...f,state,age_sec:age,settlement_grade:false});
    }
  }
  merged.set('weather_minutetemp',weather);
  const feeds=[...merged.values()].map(f=>{
    const age=sourceAge(f.last_source_ts,Date.now());
    return {...f,age_sec:age,state:f.state==='CONNECTED'&&age===null?'DEGRADED':f.state==='CONNECTED'&&age!==null&&age>f.stale_after_sec?'STALE':f.state};
  });
  return res.status(200).json({status:'research_telemetry',utc_time:new Date().toISOString(),feeds,worker_verified:backend.proxied&&Array.isArray(backend.data?.feeds)});
}
