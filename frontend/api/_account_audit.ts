// Server-only read-only account evidence. Never send credentials or positions to the cloud worker.
import crypto from 'node:crypto';

const BASE='https://external-api.kalshi.com/trade-api/v2';
const TTL=60000;
type Read=(path:string)=>Promise<any>;
const number=(v:unknown)=>typeof v==='string'&&/^-?\d+(\.\d+)?$/.test(v)&&Number.isFinite(Number(v));
const stamp=(s:unknown)=>typeof s==='string'&&/(Z|[+-]\d\d:\d\d)$/.test(s)&&Number.isFinite(Date.parse(s));
function credentials(){
  const keyId=(process.env.KALSHI_KEY_ID||process.env.BOI_KALSHI_KEY_ID||'').trim();
  let pem=(process.env.KALSHI_PRIVATE_KEY||process.env.BOI_KALSHI_PRIVATE_KEY||'').trim().replace(/\\n/g,'\n');
  if(!keyId||!pem)throw Error('Account credentials unavailable');
  if(!pem.includes('-----BEGIN '))pem='-----BEGIN PRIVATE KEY-----\n'+pem+'\n-----END PRIVATE KEY-----';
  const key=crypto.createPrivateKey(pem);
  if(!['ed25519','rsa','rsa-pss'].includes(key.asymmetricKeyType||''))throw Error('Unsupported signing key');
  return {keyId,key};
}
function reader():Read{
  const {keyId,key}=credentials();
  return async path=>{
    if(!/^\/portfolio\/(positions|fills|balance)(\?|$)/.test(path))throw Error('Read route denied');
    const ts=Date.now().toString();
    const message=Buffer.from(ts+'GET/trade-api/v2'+path.split('?')[0]);
    const signature=key.asymmetricKeyType==='ed25519'?crypto.sign(null,message,key):crypto.sign('sha256',message,{key,padding:crypto.constants.RSA_PKCS1_PSS_PADDING,saltLength:crypto.constants.RSA_PSS_SALTLEN_DIGEST});
    const r=await fetch(BASE+path,{method:'GET',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(3500),headers:{Accept:'application/json','KALSHI-ACCESS-KEY':keyId,'KALSHI-ACCESS-TIMESTAMP':ts,'KALSHI-ACCESS-SIGNATURE':signature.toString('base64')}});
    if(!r.ok){const body=await r.json().catch(()=>null);throw Error(accountProviderCode(r.status,body?.error));}
    return r.json();
  }
}
async function pages(read:Read,path:string,field:string){
  const rows:any[]=[], seen=new Set<string>();
  for(let page=0;page<3;page++){
    const d=await read(path+(page?'&cursor='+encodeURIComponent([...seen].at(-1)!):''));
    if(!Array.isArray(d?.[field])||typeof d.cursor!=='string')throw Error('Account response schema incomplete');
    rows.push(...d[field]);
    if(!d.cursor)return rows;
    if(seen.has(d.cursor))throw Error('Repeated pagination cursor');
    seen.add(d.cursor);
  }
  throw Error('Account snapshot truncated');
}

export function accountProviderCode(status:number,error:any):string{
 const base='Account read unavailable (HTTP '+status+')';
 if(status!==401)return base;
 const headerCodes=['header_timestamp_expired','header_timestamp_is_invalid','signature_is_missing_from_headers','timestamp_is_missing_from_headers'];
 if(headerCodes.includes(error?.code))return base+' '+error.code;
 if(error?.code==='authentication_error'&&['INVALID_PARAMETER','NOT_FOUND','INCORRECT_API_KEY_SIGNATURE'].includes(error?.details))return base+' '+error.details;
 return base;
}
export function accountFailure(error:unknown):string{
 const msg=error instanceof Error?error.message:'';
 const reasons:Record<string,string>={
  'header_timestamp_expired':'Kalshi request clock outside accepted time window.',
  'header_timestamp_is_invalid':'Kalshi rejected request timestamp format.',
  'signature_is_missing_from_headers':'Kalshi signature header missing.',
  'timestamp_is_missing_from_headers':'Kalshi timestamp header missing.',
  'INVALID_PARAMETER':'Kalshi rejected the API key ID format.',
  'NOT_FOUND':'Kalshi key ID not found in production; check environment and revocation.',
  'INCORRECT_API_KEY_SIGNATURE':'Kalshi signature mismatch; verify matching key ID and private key.'
 };
 const prefix='Account read unavailable (HTTP 401) ';
 if(msg.startsWith(prefix)&&Object.prototype.hasOwnProperty.call(reasons,msg.slice(prefix.length)))return reasons[msg.slice(prefix.length)];
 const match=/^Account read unavailable \(HTTP (\d{3})\)$/.exec(msg);
 if(match){
  const status=Number(match[1]);
  if(status===401||status===403)return 'Kalshi account authorization rejected (HTTP '+status+'); check API key ID and matching private key.';
  if(status===429)return 'Kalshi account read rate limited (HTTP 429).';
  return 'Kalshi account read failed (HTTP '+status+').';
 }
 if(msg==='Account credentials unavailable')return 'Kalshi account credentials missing.';
 if(msg==='Unsupported signing key'||/error:|DECODER|PEM routines/i.test(msg))return 'Kalshi signing key could not be loaded; check private key format.';
 if(msg==='Account response schema incomplete'||msg==='Repeated pagination cursor'||msg==='Account snapshot truncated')return 'Kalshi account response incomplete; no exposure claim.';
 return 'Kalshi account read unavailable; authorization or transport not verified.';
}

export async function inspectAccount(read:Read,now=Date.now()){
  const minTs=Math.floor((now-86400000)/1000);
  const [positionResult,fillResult]=await Promise.allSettled([
    pages(read,'/portfolio/positions?settlement_status=unsettled&limit=100','market_positions'),
    pages(read,'/portfolio/fills?min_ts='+minTs+'&limit=100','fills')
  ]);
  const results=[{id:11,ok:false,summary:'Positions unavailable or incomplete; exposure cannot be verified.'},{id:14,ok:false,summary:'Recent fills unavailable or incomplete; behavioral history cannot be verified.'}];
  if(positionResult.status==='rejected')results[0].summary=accountFailure(positionResult.reason);
  if(fillResult.status==='rejected')results[1].summary=accountFailure(fillResult.reason);
  if(positionResult.status==='fulfilled'){
    const seen=new Set<string>(); let valid=true;
    for(const p of positionResult.value){
      const id=String(p?.exchange_index??'')+':'+String(p?.ticker??'');
      if(typeof p?.ticker!=='string'||!p.ticker||seen.has(id)||!number(p.position_fp)||!number(p.market_exposure_dollars)){valid=false;break}
      seen.add(id);
    }
    if(valid)results[0]={id:11,ok:true,summary:'Read-only position inventory checked across returned pages. Full exposure limits, resting orders and drawdown enforcement are not certified.'};
  }
  if(fillResult.status==='fulfilled'){
    const ids=new Set<string>();let valid=true;
    for(const f of fillResult.value){
      if(typeof f?.fill_id!=='string'||!f.fill_id||ids.has(f.fill_id)||!stamp(f.created_time)||Date.parse(f.created_time)>now+2000||Date.parse(f.created_time)<minTs*1000||!number(f.count_fp)){valid=false;break}
      ids.add(f.fill_id);
    }
    if(valid)results[1]={id:14,ok:true,summary:'Read-only rolling 24-hour fill history checked. Loss attribution, cooldowns and behavioral enforcement are not certified.'};
  }
  return results;
}
let cached:{at:number;results:Awaited<ReturnType<typeof inspectAccount>>}|null=null;
let pending:Promise<NonNullable<typeof cached>>|null=null;
export async function accountAudit(){
  if(cached&&Date.now()-cached.at<TTL)return cached;
  if(!pending)pending=(async()=>{
    let results:Awaited<ReturnType<typeof inspectAccount>>;
    try{results=await inspectAccount(reader())}
    catch(e){const summary=accountFailure(e);results=[{id:11,ok:false,summary},{id:14,ok:false,summary}]}
    return cached={at:Date.now(),results};
  })().finally(()=>{pending=null});
  return pending;
}
export async function attachAccountAudit(agents:any[]){
  const audit=await accountAudit();
  const ts=new Date(audit.at).toISOString();
  return agents.map(a=>{
    const id=Number(a.name?.split('-')[1]), r=audit.results.find(v=>v.id===id);
    if(!r)return a;
    return {...a,role:id===11?'Portfolio position audit (on-demand, read-only)':'Recent fill-history audit (on-demand, read-only)',
      status:r.ok?'READ_ONLY_CHECKED':'DEGRADED',last_active_utc:ts,decisions_count:null,errors_count:null,last_error:r.ok?null:r.summary,
      recent_logs:[{ts,summary:r.summary}]};
  });
}
