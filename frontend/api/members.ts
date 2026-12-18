import { AccountError, db, forbidden, identity, invalid, logout, marketConsent, preflight, protect, provider,
         replyError, requireVerifiedEmails, sessionCookies } from './_access.js';
import { memberOAuth } from './_member_oauth.js';
import { evaluateLiveMarkets } from './_eval.js';
import { fetchLiveKalshiMarkets } from './markets.js';

const site = 'https://betting.bridgebox.ai/';
const emailPattern = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const handle = /^[a-z][a-z0-9_]{2,31}$/;
const badLogin = () => new AccountError(401,'Check your username or email and password, and confirm your email before signing in.');
function requireEmail(value:unknown) {
  if (typeof value!=='string'|| value.length>254 || !emailPattern.test(value.trim())) invalid();
  return value.trim().toLowerCase();
}
async function recover(email:string) {
  const r = await provider('/auth/v1/recover?redirect_to='+encodeURIComponent(site),{email});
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
      ? ['signup','login','logout','forgot','reset','manage','sendReset','settle','ledger','accept','watchlist','connect','disconnect']
      : req.method==='GET' ? ['session','clients','watchlist','portfolio','callback','ledger','markets','ready'] : [];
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

    if (user.role==='owner') {
      if (op==='clients') return ok(await rpc('clients'));
      if (!['sendReset','manage','ledger','settle'].includes(op) || !post) throw forbidden();
      const {id,status,rateBps,version,netCents,reference,settledAt} = body;
      if (typeof id!=='string'|| !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id)||id===user.id) invalid();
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
