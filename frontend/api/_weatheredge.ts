// Fixed, owner-only service bridge. No provider key, arbitrary URLs or client-supplied auth forwarding.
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
  return res.status(200).json(d);
 }catch{return res.status(502).json({error:'Private weather service unavailable'});}
}
