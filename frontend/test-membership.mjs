import test, {afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {randomBytes} from 'node:crypto';

process.env.NODE_ENV='production';
process.env.VERCEL='1';
process.env.BOI_AUTH_URL='https://test-project.supabase.co';
process.env.BOI_AUTH_PUBLISHABLE_KEY='sb_publishable_fixture';
process.env.BOI_MEMBER_GATE=randomBytes(32).toString('base64url');
const original=global.fetch;
afterEach(()=>{global.fetch=original;delete process.env.KALSHI_CLIENT_MARKETS});
const routes=['orders','kill_switch','agents','health','portfolio','settings/kalshi','markets','opportunities','best_trade','calibration','members'];
const handlers={};
for(const route of routes) {
  const result=await build({entryPoints:['api/'+route+'.ts'],bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
  handlers[route]=(await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].text).toString('base64'))).default;
}
const member={id:'71082bd1-a8ed-49fa-95a2-910bc10db632',email:'client@example.test',status:'active',role:'client',feeVersion:4,acceptedVersion:4};
const owner={...member,id:'00c48a7e-e349-4f14-8664-ba19ec940bf6',role:'owner'};
const json=(v,status=200)=>new Response(JSON.stringify(v),{status});
function mock(user=member,other=()=>json({},503)) {
  const calls=[];
  global.fetch=async(url,init)=>{
    const body=JSON.parse(init.body||'{}');
    calls.push({url,body,init});
    if(url.endsWith('/rpc/boi_member')&&body.op==='session') return json(user);
    return other(url,init,body);
  };
  return calls;
}
async function invoke(op,body,headers={},path='members',query={}) {
  const result={headers:{}};
  const req={method:body?'POST':'GET',body,query:{op,...query},headers:{
    'content-type':'application/json',host:'betting.bridgebox.ai',origin:'https://betting.bridgebox.ai',
    cookie:'__Host-boi_access=fixture','x-boi-member':member.id,...headers}};
  const res={setHeader(k,v){result.headers[k]=v},status(n){result.status=n;return res},json(data){result.body=data},end(){}};
  await handlers[path](req,res);
  return result;
}
test('every private handler refuses anonymous and client access before any private provider reads',async()=>{
  const calls=mock();
  for (const route of routes.slice(0,-1)) {
    for(const body of [undefined,{role:'owner',id:owner.id}]) {
      assert.equal((await invoke('',body,{cookie:''},route)).status,401,route);
      assert.equal((await invoke('',body,{},route)).status,403,route);
    }
  }
  assert.ok(calls.every(c=>c.body.op==='session'));
});
test('private research and exchange endpoints never become client privileges after market licensing',async()=>{
  process.env.KALSHI_CLIENT_MARKETS='true';
  const calls=mock();
  for(const view of ['weatheredge','astra','evidence_review','discussion','discussion_search','catalog']) {
    assert.equal((await invoke('',undefined,{},'markets',{view})).status,403);
  }
  for(const op of ['clients','connect','portfolio']) assert.equal((await invoke(op,op==='connect'?{}:undefined)).status,403);
  assert.ok(calls.every(c=>c.body.op==='session'));
});
test('server owns role, id, rate and ledger. Client input cannot select a different account',async()=>{
  const calls=mock(member,(_url,_init,body)=>json(body.args));
  for(const op of ['manage','sendReset','settle','ledger']) assert.equal((await invoke(op,{id:owner.id})).status,403);
  const w=await invoke('watchlist',{ticker:'KXBTC-TEST',save:true,actor:owner.id,role:'owner'});
  assert.deepEqual(w.body,{ticker:'KXBTC-TEST',save:true,actor:member.id});
  assert.equal((await invoke('accept',{version:4},{'x-boi-member':owner.id})).status,403);
  assert.equal((await invoke('accept',{version:4},{origin:'https://other.test'})).status,403);
  assert.equal((await invoke('watchlist',{ticker:'https://other.test',save:true})).status,400);
  assert.deepEqual(calls.filter(c=>c.body.op!=='session').map(c=>c.body.op),['watchlist']);
});
test('disabled or unconsented client gets no shortcuts or market data',async()=>{
  for (const user of [{...member,status:'suspended'},{...member,status:'pending'},{...member,acceptedVersion:null}]) {
    const calls=mock(user);
    for (const op of ['watchlist','markets','portfolio']) assert.equal((await invoke(op)).status,403);
    assert.ok(calls.every(c=>c.body.op==='session'));
  }
});
test('verified owner can update only validated terms, password reset goes to the directory address',async()=>{
  const sent=[];
  const calls=mock(owner,(url,_init,body)=>{
    if(url.includes('/recover?')) sent.push(body.email);
    return json(body.op==='resetAddress'?{email:member.email}:{success:true});
  });
  const headers={'x-boi-member':owner.id};
  const m={id:member.id,version:4,status:'active',rateBps:1250};
  assert.equal((await invoke('manage',{...m,role:'owner'},headers)).status,200);
  assert.deepEqual(calls.at(-1).body.args,{...m,actor:owner.id});
  for(const rateBps of [-1,0.75,10001,'250',null]) assert.equal((await invoke('manage',{...m,rateBps},headers)).status,400);
  assert.equal((await invoke('sendReset',{id:member.id,email:'other@example.test'},headers)).status,200);
  assert.deepEqual(sent,[member.email]);
  const item={id:member.id,version:4,settledAt:new Date().toISOString(),netCents:-1000,reference:'R-1'};
  assert.equal((await invoke('settle',{...item,commissionCents:900,rateBps:5500},headers)).status,200);
  assert.deepEqual(calls.at(-1).body.args,{...item,actor:owner.id});
});
test('username login uses a verified email, private cookies and no passwords in the database or response',async()=>{
  const password='example-pass-fixture';
  const calls=mock(member,(url,_init,body)=>{
    if (body.op==='preflight') return json({email:member.email});
    if (url.endsWith('/settings')) return json({mailer_autoconfirm:false,external:{email:true}});
    if (url.endsWith('grant_type=password')) return json({user:{email_confirmed_at:new Date().toISOString()},access_token:'access',refresh_token:'refresh'});
    return json({},503);
  });
  const result=await invoke('login',{identifier:'Client',password,role:'owner'});
  assert.equal(result.status,200);
  assert.equal(calls[0].body.args.username,'client');
  assert.deepEqual(calls[2].body,{email:member.email,password});
  assert.ok(calls.filter(c=>c.body.op).every(c=>!JSON.stringify(c.body).includes(password)));
  assert.deepEqual(result.body,{success:true});
  assert.ok(result.headers['Set-Cookie'].every(c=>c.startsWith('__Host-')&&c.includes('HttpOnly; SameSite=Lax')&&c.endsWith('; Secure')));
});
test('signup sends only username metadata. Unverified or auto-confirmed sessions fail closed',async()=>{
  let auto=false;
  const calls=mock(member,(url)=>url.endsWith('/settings')?json({mailer_autoconfirm:auto,external:{email:true}}):json({}));
  const form={username:'test_user',email:member.email,password:'example-pass-fixture',adult:true,role:'owner',status:'active'};
  assert.equal((await invoke('signup',form)).status,200);
  assert.deepEqual(calls.at(-1).body.data,{username:'test_user'});
  assert.equal((await invoke('login',{identifier:member.email,password:form.password})).status,401);
  auto=true;
  assert.equal((await invoke('signup',form)).status,503);
  assert.equal((await invoke('login',{identifier:member.email,password:form.password})).status,503);
});
test('provider errors are redacted and sign-out expires both cookies',async()=>{
  mock(member,()=>{throw Error('private upstream text')});
  const r=await invoke('forgot',{email:member.email});
  assert.equal(r.status,503); assert.ok(!JSON.stringify(r).includes('private upstream'));
  const out=await invoke('logout',{});
  assert.equal(out.status,200);assert.ok(out.headers['Set-Cookie'].every(c=>c.includes('Max-Age=0')));
});
test('partial lists are usable, failed reads become stale, and legacy cent quotes are normalized',async()=>{
  let down=false;
  mock(owner,(url)=>{
    if(down) return json({},503);
    if(url.includes('/orderbook?')) return json({orderbook:{yes:[[30,12]],no:[[48,3]]}});
    if(url.includes('/markets/')) return json({market:{ticker:'KXBTC-TEST'}});
    return json({markets:[{ticker:'KXBTC-TEST',yes_bid_dollars:'0.40',yes_ask_dollars:'0.50'}]});
  });
  const data=await invoke('',undefined,{},'markets');
  assert.equal(data.body.markets[0].is_stale,false);assert.equal(data.body.markets[0].status,'unknown');
  const details=await invoke('',undefined,{},'markets',{ticker:'KXBTC-TEST'});
  assert.deepEqual(details.body.orderbook.yes_asks,[['0.5200','3']]);
  down=true;
  assert.equal((await invoke('',undefined,{},'markets')).body.markets[0].is_stale,true);
  assert.equal((await invoke('',undefined,{},'markets',{ticker:'KXBTC-TEST'})).status,502);
});

test('board shares complete open weather quotes at original age, without leaking the private feed',async()=>{
  process.env.KALSHI_CLIENT_MARKETS='true';
  const ticker='KXHIGHMIA-26DEC18-B78.5';
  const calls=mock(member,(url)=>url.includes('series_ticker=KXHIGHMIA')?
    json({cursor:'',markets:[{ticker,event_ticker:'KXHIGHMIA-26DEC18',status:'active',title:'Miami'}]}):json({},503));
  // Load together to exercise the same module cache as the deployed markets handler.
  const bundle=await build({entryPoints:['api/markets.ts'],bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
  const mod=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].text).toString('base64')+'#warm');
  const before=Date.now();
  const list=await mod.fetchLiveKalshiMarkets();
  assert.equal(list.length,1);
  assert.ok(Date.parse(list[0].fetched_at)>=before);
  const res={setHeader(){},status(){return res},json(){}};
  await mod.default({headers:{cookie:'__Host-boi_access=fixture'},method:'GET',query:{view:'weather_odds',ticker}},res);
  assert.ok(!calls.some(c=>c.url.includes('event_ticker=') || c.url.includes('weatheredge.bridgebox.ai')));
});

test('clients cannot invite, resend, read business records or resolve requests, even after consent', async()=>{
  const calls=mock();
  for(const [op,body] of [['invitations'],['finance'],['invite',{}],['revokeInvite',{}],['resendVerification',{}],['ticketStatus',{}]]) {
    assert.equal((await invoke(op,body)).status,403,op);
    assert.equal((await invoke(op,body,{cookie:''})).status,401,op);
  }
  assert.ok(calls.every(c=>c.body.op==='session'));
});

test('invitations use whole basis points, preserve the owner identity and never create a login or send on save', async()=>{
  const headers={'x-boi-member':owner.id};
  const calls=mock(owner,(_url,_init,req)=>json(req.args));
  const input={email:'  Customer@Example.Test ',name:'  Client  ',rateBps:1250,actor:member.id,status:'active'};
  assert.deepEqual((await invoke('invite',input,headers)).body,{email:'customer@example.test',name:'Client',rateBps:1250,actor:owner.id});
  for (const extra of [{rateBps:-1},{rateBps:1.5},{rateBps:10001},{name:'x'.repeat(81)},{name:'x\ncc:test'},{email:'first,last@example.test'}])
    assert.equal((await invoke('invite',{...input,...extra},headers)).status,400);
  assert.equal((await invoke('invite',input,{...headers,origin:'https://other.example'})).status,403);
  assert.equal((await invoke('revokeInvite',{id:'x'},headers)).status,400);
  assert.equal((await invoke('invite',undefined,headers)).status,405);
  assert.deepEqual(calls.filter(c=>c.body.op!=='session').map(c=>c.body.op),['invite']);
});

test('only an outstanding unverified invitation allows a confirmation resend to the stored address', async()=>{
  const headers={'x-boi-member':owner.id};
  const body={id:member.id,email:'other@example.test',redirect_to:'https://other.example'};
  let status='unverified';
  const deliveries=[];
  mock(owner,(url,_init,req)=>{
    if(req.op==='invitations') return json({invitations:[{id:member.id,email:member.email,status}]});
    deliveries.push({url,req});
    return json({ignored:'upstream data'});
  });
  assert.deepEqual((await invoke('resendVerification',body,headers)).body,{success:true});
  for(status of ['registered','invited','expired','revoked'])
    assert.equal((await invoke('resendVerification',body,headers)).status,409);
  assert.deepEqual(deliveries,[{
    url:process.env.BOI_AUTH_URL+'/auth/v1/resend?redirect_to='+encodeURIComponent('https://betting.bridgebox.ai/'),
    req:{type:'signup',email:member.email},
  }]);
});

test('pending members can seek help without impersonating another person or changing access',async()=>{
  const user={...member,status:'pending',acceptedVersion:null};
  const calls=mock(user,(_url,_init,req)=>json(req.args));
  const spoof={actor:owner.id,clientId:owner.id,author:'owner',id:owner.id,subject:'Help',body:'Approval?'};
  assert.deepEqual((await invoke('openTicket',spoof)).body,{actor:member.id,subject:'Help',body:'Approval?'});
  assert.deepEqual((await invoke('replyTicket',spoof)).body,{actor:member.id,id:owner.id,body:'Approval?'});
  assert.deepEqual((await invoke('tickets')).body,{actor:member.id});
  for(const extra of [{body:' '},{subject:' '},{subject:'x'.repeat(101)},{body:'x'.repeat(1501)}])
    assert.equal((await invoke('openTicket',{...spoof,...extra})).status,400);
  assert.equal((await invoke('tickets',undefined,{'x-boi-member':owner.id})).status,403);
  assert.ok(calls.every(c=>c.url.endsWith('/rpc/boi_member')));
  const blocked=mock({...member,status:'suspended'});
  assert.equal((await invoke('tickets')).status,403);
  assert.equal((await invoke('replyTicket',spoof)).status,403);
  assert.ok(blocked.every(c=>c.body.op==='session'));
});

test('pilot availability is server-owned and monthly rate changes fail with a clear message',async t=>{
  const env = { KALSHI_CLIENT_SYNC:'true', KALSHI_CLIENT_PILOT_IDS:member.id };
  for (const [k,v] of Object.entries(env)) {
    const previous=process.env[k];
    process.env[k]=v;
    t.after(()=>{if(previous===undefined) delete process.env[k];else process.env[k]=previous;});
  }
  const headers={'x-boi-member':owner.id};
  mock(owner,(_url,_init,body)=>body.op==='clients'?json({clients:[member]}):json({error:'rateLocked'}));
  assert.equal((await invoke('clients',undefined,headers)).body.clients[0].syncEnabled,true);
  assert.equal((await invoke('session',undefined,headers)).body.user.syncEnabled,false);
  const rate=await invoke('manage',{id:member.id,status:'active',rateBps:875,version:4},headers);
  assert.equal(rate.status,409);
  assert.match(rate.body.error,/next UTC month/);
  mock(member);
  assert.equal((await invoke('session')).body.user.syncEnabled,true);
  delete process.env.KALSHI_CLIENT_PILOT_IDS;
  assert.equal((await invoke('session')).body.user.syncEnabled,false);
});

test('exit monitoring status and push registration are restricted to the owner',async()=>{
  const client=mock();
  assert.equal((await invoke('',undefined,{},'portfolio',{watch:'status'})).status,403);
  assert.equal((await invoke('',{subscription:{}},{},'portfolio',{watch:'subscribe'})).status,403);
  assert.ok(client.every(c=>c.body.op==='session'));
  const calls=mock(owner,(_u,_i,b)=>json({enabled:b.op==='status'}));
  assert.equal((await invoke('',undefined,{},'portfolio',{watch:'status'})).body.enabled,true);
  assert.equal((await invoke('',{endpoint:'https://example.org/'},{},'portfolio',{watch:'unsubscribe'})).status,400);
  assert.equal((await invoke('',{endpoint:'https://fcm.googleapis.com/fcm/send/test'},{origin:'https://example.org'},'portfolio',{watch:'unsubscribe'})).status,403);
  assert.equal((await invoke('',{}, {},'portfolio',{watch:'save'})).status,400);
  assert.deepEqual(calls.filter(c=>c.body.op!=='session').map(c=>c.body.op),['status']);
});

test('only the owner can read paper results or request test pushes or paper changes',async()=>{
  const calls=mock();
  for(const watch of ['paper','paper-state','test-alert']) {
    const body=watch==='paper'?undefined:{enabled:true};
    assert.equal((await invoke('',body,{},'portfolio',{watch})).status,403);
    assert.equal((await invoke('',body,{cookie:''},'portfolio',{watch})).status,401);
  }
  assert.ok(calls.every(c=>c.body.op==='session'));
  const own=mock(owner);
  for(const watch of ['paper-state','test-alert']) {
    const headers={origin:'https://another.example','x-boi-member':owner.id};
    assert.equal((await invoke('',{enabled:true},headers,'portfolio',{watch})).status,403);
  }
  assert.ok(own.every(c=>c.body.op==='session'));
});
