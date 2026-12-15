// Public discussion retrieval, no positions, wallets or account credentials returned.
const GAMMA='https://gamma-api.polymarket.com';
const date=(s:unknown)=>typeof s==='string'&&/(Z|[+-]\d\d:\d\d)$/.test(s)&&Number.isFinite(Date.parse(s))?s:null;
const plain=(s:unknown,n:number)=>typeof s==='string'?s.trim().slice(0,n):'';
export function triage(rows:any[],now=Date.now()){
 const seen=new Set<string>(),ids=new Set<string>(),out=[];let excluded=0;
 for(const r of rows.slice(0,100)){
  const body=plain(r?.body,1800),id=plain(String(r?.id??''),100),created=date(r?.createdAt);
  const normalized=body.toLowerCase().replace(/\s+/g,' ').replace(/[\p{P}\p{S}]/gu,'').trim();
  if(!id||!body||!normalized||ids.has(id)||seen.has(normalized)||!created||Date.parse(created)>now){excluded++;continue}
  ids.add(id);seen.add(normalized);
  const links=(body.match(/https?:\/\/[^\s<>"']+/gi)||[]).slice(0,5);
  const flags=[];
  if(links.length)flags.push('source link supplied, not verified');
  if(body.length<35)flags.push('limited detail');
  if(/\b(guaranteed|free money|lock|can't lose|100% certain|all in|insider)\b/i.test(body))flags.push('unsupported certainty or promotional language');
  if((now-Date.parse(created))/86400000>7)flags.push('older than seven days');
  out.push({id,body,created,flags,classification:links.length?'CHECKABLE_LEAD':'UNVERIFIED_COMMENT',probability_weight:0});
 }
 return {comments:out,excluded};
}
async function read(path:string){
 const r=await fetch(GAMMA+path,{headers:{Accept:'application/json'},redirect:'error',cache:'no-store',signal:AbortSignal.timeout(8000)});
 if(!r.ok)throw Error('Source unavailable');
 return r.json();
}
export function comparisonCandidates(d:any){
 if(!Array.isArray(d?.events))throw Error('Invalid public search response');
 const seen=new Set<string>();
 return d.events.filter((e:any)=>{
  if(typeof e?.slug!=='string'||! /^[a-z0-9-]{1,160}$/.test(e.slug)||!plain(e.title,300)||e.closed!==false||e.active!==true||seen.has(e.slug))return false;
  seen.add(e.slug);return true;
 }).slice(0,10).map((e:any)=>({slug:e.slug,title:plain(e.title,300),end_date:date(e.endDate)}));
}
export async function discussionSearch(req:any,res:any){
 if(req.method!=='GET')return res.status(405).json({error:'Method not allowed'});
 const query=req.query?.q;
 if(typeof query!=='string'||query.trim().length<3||query.length>300)return res.status(400).json({error:'Invalid search'});
 try{
  const q=new URLSearchParams({q:query.trim(),limit_per_type:'10',search_profiles:'false',search_tags:'false'});
  const events=comparisonCandidates(await read('/public-search?'+q));
  return res.status(200).json({events,notice:'Search results are not verified equivalent contracts.'});
 }catch{return res.status(502).json({error:'Public search unavailable'})}
}
let cache=new Map<string,{time:number;data:any}>();
export async function discussion(req:any,res:any){
 if(req.method!=='GET')return res.status(405).json({error:'Method not allowed'});
 const slug=req.query?.slug;
 if(typeof slug!=='string'||! /^[a-z0-9-]{1,160}$/.test(slug))return res.status(400).json({error:'Enter an exact public event slug'});
 try{
  const old=cache.get(slug);if(old&&Date.now()-old.time<60000)return res.status(200).json(old.data);
  const event=await read('/events/slug/'+slug);
  const id=String(event?.id??'');if(!/^\d+$/.test(id)||event.slug!==slug)throw Error('Event not verified');
  const q=new URLSearchParams({parent_entity_id:id,parent_entity_type:'Event',limit:'100',order:'createdAt',ascending:'false'});
  const rows=await read('/comments?'+q);
  if(!Array.isArray(rows))throw Error('Invalid comment list');
  const d={event:{id,slug,title:plain(event.title,300),description:plain(event.description,4000),end_date:date(event.endDate)},...triage(rows),retrieved:new Date().toISOString(),page_limit:100,possibly_truncated:rows.length>=100,notice:'Cross-platform event equivalence is not established. These are unverified public opinions, not probability inputs.'};
  if(cache.size>=30)cache.delete(cache.keys().next().value!);cache.set(slug,{time:Date.now(),data:d});
  return res.status(200).json(d);
 }catch{return res.status(502).json({error:'Public discussion source unavailable; no comments substituted'})}
}
