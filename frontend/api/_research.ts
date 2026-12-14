// Dedicated read-only telemetry service. No account credentials or order forwarding.
export async function researchTelemetry(){
  const base=process.env.BOI_TELEMETRY_URL, token=process.env.BOI_TELEMETRY_TOKEN;
  if(!base||!token)return null;
  try{
    const url=new URL(base);
    if(url.protocol!=='https:'||url.username||url.password||url.pathname!=='/'||url.search||url.hash)return null;
    const r=await fetch(new URL('/api/telemetry',url),{headers:{Authorization:'Bearer '+token,Accept:'application/json'},cache:'no-store',redirect:'error',signal:AbortSignal.timeout(4000)});
    if(!r.ok)return null;
    const d=await r.json();
    if(d.operational_mode!=='persistent_research'||!Array.isArray(d.agents)||!Array.isArray(d.feeds)||!d.calibration)return null;
    const age=Date.now()-Date.parse(d.last_cycle);
    if(d.worker_verified!==true||!Number.isFinite(age)||age<0||age>120000)return null;
    return d;
  }catch{return null;}
}
