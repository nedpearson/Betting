import { AccountError, db, forbidden, identity, invalid, logout, marketConsent, preflight, protect, provider,
         replyError, requireVerifiedEmails, sessionCookies } from './_access.js';
import { memberOAuth } from './_member_oauth.js';
import { evaluateLiveMarkets } from './_eval.js';
import { fetchLiveKalshiMarkets } from './markets.js';
import type { Invitation } from '../src/membership.js';
import { kalshiClientAllowed } from './_client_kalshi.js';

const site = 'https://betting.bridgebox.ai/';
const emailPattern = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const handle = /^[a-z][a-z0-9_]{2,31}$/;
const requireId = (id:unknown) => {
  if (typeof id!=='string' || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id)) invalid();
  return id;
};
function textField(value:unknown,max:number,multiline=false) {
  if (typeof value!=='string' || !value.trim() || value.length>max ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value) ||
      (!multiline && /[\t\r\n]/.test(value))) invalid();
  return value.trim();
}
const badLogin = () => new AccountError(401,'Check your username or email and password, and confirm your email before signing in.');
function requireEmail(value:unknown) {
  if (typeof value!=='string'|| value.length>254 || !emailPattern.test(value.trim())) invalid();
  return value.trim().toLowerCase();
}
async function recover(email:string) {
  const r = await provider('/auth/v1/recover?redirect_to='+encodeURIComponent(site),{email});
  if (r.status===429) throw new AccountError(429,'Reset requests are limited. Check your inbox for a recent email before requesting another link.');
  if (!r.ok) throw new AccountError(503,'Password reset email is unavailable. Wait a few minutes and try again.');
  return {message:'If this address is registered, check your inbox for a reset link.'};
}
async function accountAccess(op:string, req:any,res:any,body:any) {
  if (op==='logout') {
    await logout(req,res); return {success:true};
  }
  const name = op==='login'?body.identifier:body.username;
  const username = typeof name==='string' ? name.trim().toLowerCase() : '';
  const lookup = await preflight(req,op==='login' && handle.test(username)?username:'');
  const email = op==='login' ? (handle.test(username)?lookup.email:requireEmail(username)) : requireEmail(body.email);
  if (op==='forgot') return recover(email);
  const password = body.password;
  if (typeof password!=='string'||password.length<(op==='login'?1:12)||password.length>128) invalid();
  if (op==='reset') {
    const token = body.access_token;
    if (!token || typeof token!=='string' || token.length>8192) invalid();
    const check = await provider('/auth/v1/user',undefined,token);
    if (!check.ok || !check.data?.email_confirmed_at || check.data?.email?.toLowerCase()!==email)
      throw new AccountError(400,'Verify the email address or request a fresh recovery link.');
    const change = await provider('/auth/v1/user',{password},token,'PUT');
    if (!change.ok) throw new AccountError(400,'Password could not be updated. Request a new link or choose a different password.');
    await provider('/auth/v1/logout',{},token);
    sessionCookies(res);
    return {message:'Password updated. Please sign in again.'};
  }
  await requireVerifiedEmails();
  if (op==='signup') {
    if (body.adult!==true || !handle.test(username)) invalid();
    const r = await provider('/auth/v1/signup?redirect_to='+encodeURIComponent(site),
      {email,password,data:{username}});
    if (!r.ok) throw new AccountError(r.status===429?429:400,
      r.status===429 ? 'Email requests are limited. Please wait before trying again.' :
      'Registration failed. Try a different username or contact the administrator about email delivery.');
    return {message:'Check your email for a confirmation link, then sign in.'};
  }
  // Unknown handles take the same password endpoint and get the same generic response.
  const r = await provider('/auth/v1/token?grant_type=password',{email:email || 'unknown@example.invalid',password});
  if (!email || !r.ok || !r.data?.access_token || !r.data?.user?.email_confirmed_at) throw badLogin();
  await db('session',{},r.data.access_token);
  sessionCookies(res,r.data);
  return {success:true};
}

export default async function handler(req:any,res:any) {
  try {
    protect(req,res);
    const op = req.query?.op;
    const post = req.method==='POST';
    const methods = post
      ? ['signup','login','logout','forgot','reset','manage','sendReset','settle','ledger','accept','watchlist','connect','disconnect',
         'invite','revokeInvite','resendVerification','openTicket','replyTicket','ticketStatus']
      : req.method==='GET' ? ['session','clients','watchlist','portfolio','callback','ledger','markets','ready',
         'invitations','finance','tickets'] : [];
    if (!methods.includes(op)) return res.status(405).json({error:'Unsupported account request.'});
    const body = req.body;
    if (post && (!/^application\/json(?:;|$)/i.test(req.headers?.['content-type'] || '') || !body ||
        typeof body!=='object' || Array.isArray(body) || JSON.stringify(body).length>16000)) invalid();
    const ok = (data:any) => res.status(200).json(data);
    if (op==='ready') {
      await requireVerifiedEmails(); await db('ready');
      return ok({ok:true});
    }
    if (['signup','login','logout','forgot','reset'].includes(op)) return ok(await accountAccess(op,req,res,body));

    const {user,rpc} = await identity(req,res,op==='session' || op==='callback');
    if (op==='session') return ok({user});
    if (op!=='callback' && req.headers?.['x-boi-member']!==user.id) throw forbidden();
    if (['connect','disconnect','portfolio','callback'].includes(op))
      return await memberOAuth(req,res,op,user,rpc);

    // Pending clients can request help with onboarding. The database scopes each
    // conversation to the authenticated caller, including during a role change.
    if (['tickets','openTicket','replyTicket','ticketStatus'].includes(op)) {
      if (user.role!=='owner' && !['pending','active'].includes(user.status)) throw forbidden();
      if (op==='tickets') return ok(await rpc('tickets'));
      if (op==='openTicket') {
        if (user.role!=='client') throw forbidden();
        return ok(await rpc(op,{subject:textField(body.subject,100),body:textField(body.body,1500,true)}));
      }
      if (op==='replyTicket') return ok(await rpc(op,{id:requireId(body.id),body:textField(body.body,1500,true)}));
      if (user.role!=='owner') throw forbidden();
      if (!['open','resolved'].includes(body.status)) invalid();
      return ok(await rpc('ticketStatus',{id:requireId(body.id),status:body.status}));
    }

    if (user.role==='owner') {
      if (op==='clients') {
        const {clients} = await rpc('clients');
        return ok({clients: clients.map((client:{id:string})=>({...client,syncEnabled:kalshiClientAllowed(client.id)}))});
      }
      if (op==='invitations' || op==='finance') return ok(await rpc(op));
      if (op==='invite') {
        const email = requireEmail(body.email);
        const name = body.name===undefined || body.name==='' ? '' : textField(body.name,80);
        const rateBps = body.rateBps;
        if (!Number.isInteger(rateBps) || rateBps<0 || rateBps>10000 ||
            /[\u0000-\u001f\u007f,;<>]/.test(email)) invalid();
        return ok(await rpc(op,{email,name,rateBps}));
      }
      if (op==='revokeInvite') return ok(await rpc(op,{id:requireId(body.id)}));
      if (op==='resendVerification') {
        const id = requireId(body.id);
        const {invitations} = await rpc('invitations');
        const match = invitations.find((row:Invitation)=>row.id===id && row.status==='unverified');
        if (!match) throw new AccountError(409,'This invitation is no longer awaiting verification. Refresh to check its status.');
        // Never take an address, redirect or token from the browser. Supabase
        // handles delivery and throttling for this existing, unconfirmed signup.
        const r = await provider('/auth/v1/resend?redirect_to='+encodeURIComponent(site),
          {type:'signup',email:match.email});
        if (r.status===429) throw new AccountError(429,'Please wait before requesting another confirmation email.');
        if (!r.ok) throw new AccountError(503,'Unable to request another confirmation email. Try again later.');
        return ok({success:true});
      }
      if (!['sendReset','manage','ledger','settle'].includes(op) || !post) throw forbidden();
      const {id,status,rateBps,version,netCents,reference,settledAt} = body;
      if (requireId(id)===user.id) invalid();
      if (op==='sendReset') return ok(await recover((await rpc('resetAddress',{id})).email));
      if (op==='ledger') return ok(await rpc('ledger',{id}));
      if (!Number.isSafeInteger(version)||version<1) invalid();
      if (op==='manage') {
        if (!['active','suspended','pending'].includes(status)||!Number.isInteger(rateBps)||rateBps<0||rateBps>10000) invalid();
        return ok(await rpc('manage',{id,status,rateBps,version}));
      }
      if (!Number.isSafeInteger(netCents)||Math.abs(netCents)>1e9||typeof reference!=='string'||
          !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(reference)|| typeof settledAt!=='string' ||
          !Number.isFinite(Date.parse(settledAt)) || new Date(settledAt).toISOString()!==settledAt) invalid();
      return ok(await rpc('settle',{id,version,netCents,reference,settledAt}));
    }
    if (user.status!=='active') throw forbidden();
    if (op==='accept' && Number.isInteger(body.version)) return ok(await rpc('accept',{version:body.version}));
    if (op==='ledger' && !post) return ok(await rpc('ledger'));
    if (user.acceptedVersion!==user.feeVersion) throw forbidden();
    if (op==='watchlist') {
      if (!post) return ok(await rpc('watchlist'));
      if (typeof body.ticker!=='string'||!/^[A-Z0-9][A-Z0-9._-]{1,99}$/.test(body.ticker)||typeof body.save!=='boolean') invalid();
      return ok(await rpc('watchlist',{ticker:body.ticker,save:body.save}));
    }
    if (op==='markets' && marketConsent(user)) {
      const [markets,{opportunities,likelyWinners}] = await Promise.all([fetchLiveKalshiMarkets(),evaluateLiveMarkets()]);
      return ok({markets,opportunities,likelyWinners});
    }
    throw forbidden();
  } catch(err) {
    if (req.method==='GET' && req.query?.op==='callback') {
      res.setHeader('Location','/?kalshi=failed');
      return res.status(303).end();
    }
    return replyError(res,err);
  }
}
