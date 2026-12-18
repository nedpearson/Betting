import { createHmac } from 'node:crypto';
import { kalshiClientAllowed } from './_client_kalshi.js';
import type { Member } from '../src/membership.js';

export class AccountError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}
const unavailable = () => new AccountError(503,'Account verification is unavailable. Please try again.');
export const forbidden = () => new AccountError(403,'This account does not have access.');
const signin = () => new AccountError(401,'Sign in to continue.');
export function invalid(): never { throw new AccountError(400,'Check the information you entered.'); }
export function replyError(res:any, err:unknown) {
  const safe = err instanceof AccountError ? err : unavailable();
  return res.status(safe.status).json({error:safe.message});
}

export function protect(req:any,res:any) {
  res.setHeader('Cache-Control','private, no-store, max-age=0');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('X-Content-Type-Options','nosniff');
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const origin = req.headers?.origin;
    const host = req.headers?.host;
    if (!host || (origin !== 'https://' + host && !(process.env.NODE_ENV !== 'production' &&
        origin === 'http://' + host && /^(127\.0\.0\.1|localhost):\d+$/.test(host)))) throw forbidden();
  }
}

function config() {
  const url = process.env.BOI_AUTH_URL?.replace(/\/$/,'');
  const key = process.env.BOI_AUTH_PUBLISHABLE_KEY;
  const gate = process.env.BOI_MEMBER_GATE;
  if (!gate || gate.length<40 || !key || !url || !/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url)) throw unavailable();
  return {url,key,gate};
}

// Only fixed Auth and database functions can receive the session. Never forward
// browser Authorization headers, supplied URLs, cookies or password-bearing errors.
export async function provider(path:string, body?:unknown, token?:string, method?:string) {
  const {url,key} = config();
  const response = await fetch(url+path, {
    method:method || (body === undefined ? 'GET' : 'POST'),
    cache:'no-store', redirect:'error', signal:AbortSignal.timeout(9000),
    headers:{apikey:key,'Content-Type':'application/json',...(token ? {Authorization:'Bearer '+token} : {})},
    body:body === undefined ? undefined : JSON.stringify(body),
  });
  return {ok:response.ok, status:response.status, data:await response.json().catch(()=>null)};
}

export async function db(op:string,args:Record<string,unknown>={},token?:string) {
  const {gate} = config();
  const r = await provider('/rest/v1/rpc/boi_member',{p_gate:gate,op,args},token);
  if (token && (r.status === 401 || r.data?.error === 'signin')) throw signin();
  if (!r.ok || !r.data || typeof r.data !== 'object') throw unavailable();
  switch(r.data.error) {
    case undefined: return r.data;
    case 'duplicate': throw new AccountError(409,'That statement reference is already recorded.');
    case 'inviteExists': throw new AccountError(409,'This email already has a current invitation. Open Invitations to share it again.');
    case 'memberExists': throw new AccountError(409,'This email already has an account. Check the client directory.');
    case 'rateLocked': throw new AccountError(409,'This month already has a settlement. Change the rate next UTC month, before recording any new results.');
    case 'invalid': invalid();
    case 'version': throw new AccountError(409,'The account has changed. Refresh before continuing.');
    case 'consent': throw new AccountError(403,'The current commission terms must be accepted first.');
    case 'chronology': throw new AccountError(409,'Record settled results in order, after acceptance and before now.');
    case 'limit': throw new AccountError(429,op==='watchlist'?'Remove a saved contract before adding another.':'Too many attempts. Try again in 10 minutes.');
    default: throw forbidden();
  }
}

export async function preflight(req:any,username:string) {
  const ip = String(req.headers?.['x-real-ip'] || req.socket?.remoteAddress || 'shared').slice(0,100);
  const bucket = createHmac('sha256',config().gate).update('signin:'+ip).digest('hex');
  return db('preflight',{bucket,username});
}

const prefix = process.env.NODE_ENV === 'production' ? '__Host-' : '';
function cookie(req:any,name:string) {
  const start = prefix+'boi_'+name+'=';
  const v = String(req.headers?.cookie || '').split(';').map(x=>x.trim()).find(x=>x.startsWith(start));
  return v?.slice(start.length) || '';
}

export function sessionCookies(res:any, session?:any) {
  if (session && (!session.access_token || !session.refresh_token)) throw unavailable();
  const make = (name:string,value:string,seconds:number) => {
    if (!/^[a-z0-9._~-]*$/i.test(value)) throw unavailable();
    return prefix+'boi_'+name+'='+value+'; Path=/; HttpOnly; SameSite=Lax; Max-Age='+seconds+(prefix?'; Secure':'');
  };
  res.setHeader('Set-Cookie',[
    make('access',session?.access_token || '',session ? Math.min(3600,Number(session.expires_in) || 3600) : 0),
    make('refresh',session?.refresh_token || '',session ? 30*86400 : 0),
  ]);
}
export async function logout(req:any,res:any) {
  const token = cookie(req,'access');
  sessionCookies(res);
  if (token) await provider('/auth/v1/logout?scope=local',{},token).catch(()=>{});
}

export async function requireVerifiedEmails() {
  const r = await provider('/auth/v1/settings');
  if (!r.ok || r.data?.mailer_autoconfirm !== false || !r.data?.external?.email) throw unavailable();
}

export async function identity(req:any,res:any,refresh=false) {
  let token = cookie(req,'access');
  let user:Member | undefined;
  if (token) {
    try { user = await db('session',{},token); }
    catch(err) { if (!(err instanceof AccountError && err.status===401)) throw err; }
  }
  // The single session endpoint rotates refresh tokens. Fan-out market reads
  // must never race each other to rotate a shared refresh token.
  if (!user && refresh && cookie(req,'refresh')) {
    const rotated = await provider('/auth/v1/token?grant_type=refresh_token',{refresh_token:cookie(req,'refresh')});
    if (!rotated.ok || !rotated.data?.access_token) {
      if (rotated.status>=500 || rotated.status===429) throw unavailable();
      sessionCookies(res); throw signin();
    }
    token = rotated.data.access_token;
    user = await db('session',{},token);
    sessionCookies(res,rotated.data);
  }
  if (!user?.id || !['owner','client'].includes(user.role)) throw signin();
  const id = user.id;
  return {
    user:{...user,marketEnabled:process.env.KALSHI_CLIENT_MARKETS==='true',
      syncEnabled:user.role==='client' && kalshiClientAllowed(id)},
    rpc:(op:string,args:Record<string,unknown>={})=>db(op,{...args,actor:id},token),
  };
}

export function marketConsent(user:Member) {
  return user.role==='client' && user.status==='active' && user.marketEnabled &&
    Number.isInteger(user.feeVersion) && user.acceptedVersion===user.feeVersion;
}

export function ownerRoute(handler:(req:any,res:any)=>any) {
  return async function secured(req:any,res:any) {
    try {
      protect(req,res);
      const {user} = await identity(req,res);
      if (user.role!=='owner') throw forbidden();
    } catch(err) {return replyError(res,err);}
    return handler(req,res);
  };
}
