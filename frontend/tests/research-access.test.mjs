import { fileURLToPath } from 'node:url';
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const keys=['NODE_ENV','BOI_AUTH_URL','BOI_AUTH_PUBLISHABLE_KEY','BOI_OWNER_USER_ID','BOI_TELEMETRY_URL','BOI_TELEMETRY_TOKEN','BOI_BACKEND_URL','VITE_BACKEND_URL','BOI_MODE','BOI_LIVE_EXECUTION_CONFIRMED'];
const saved=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
const originalFetch=globalThis.fetch;
const routes={};
const calls=[];
let role='viewer';

before(async()=>{
  Object.assign(process.env,{NODE_ENV:'production',BOI_AUTH_URL:'https://auth.example.test',BOI_AUTH_PUBLISHABLE_KEY:'publishable-fixture',BOI_OWNER_USER_ID:'owner-id',BOI_TELEMETRY_URL:'https://worker.example.test',BOI_TELEMETRY_TOKEN:'worker-fixture',BOI_MODE:'intelligence_only'});
  delete process.env.BOI_BACKEND_URL;
  delete process.env.VITE_BACKEND_URL;
  delete process.env.BOI_LIVE_EXECUTION_CONFIRMED;
  for(const name of ['markets','agents','health','portfolio','settings/kalshi','orders','kill_switch','calibration','best_trade','opportunities']){
    const output=await build({entryPoints:[fileURLToPath(new URL('../api/'+name+'.ts', import.meta.url))],bundle:true,platform:'node',format:'esm',write:false,logLevel:'silent'});
    routes[name]=(await import('data:text/javascript;base64,'+Buffer.from(output.outputFiles[0].text).toString('base64'))).default;
  }
});

beforeEach(()=>{
  calls.length=0;role='viewer';
  process.env.BOI_MODE='intelligence_only';
  delete process.env.BOI_LIVE_EXECUTION_CONFIRMED;
  globalThis.fetch=async(url,init={})=>{
    const address=String(url);calls.push(address);
    if(address==='https://auth.example.test/auth/v1/user'){
      assert.equal(init.headers.Authorization,'Bearer session-fixture');
      return json({id:role==='owner'?'owner-id':'member-id',email:role+'@example.test',email_confirmed_at:'2026-12-01T00:00:00Z'});
    }
    if(address==='https://worker.example.test/api/telemetry'){
      assert.equal(init.headers.Authorization,'Bearer worker-fixture');
      return json({worker_verified:true,last_cycle:new Date().toISOString(),operational_mode:'persistent_research',
        agents:[{name:'Agent-11-PortfolioRiskManager',status:'ACTIVE',recent_logs:[{summary:'PRIVATE_OWNER_AUDIT'}]},{name:'Agent-14-BehavioralRisk',status:'ACTIVE',recent_logs:[{summary:'PRIVATE_OWNER_FILL'}]},{name:'Agent-01-MarketDiscovery',status:'ACTIVE',recent_logs:[]}],
        feeds:[{name:'nws_KNYC',state:'CONNECTED',last_source_ts:new Date().toISOString()},{name:'weather_minutetemp',state:'CONNECTED',last_source_ts:'PRIVATE_SUBSCRIBER_TIME'}],
        calibration:{status:'EVIDENCE_UNAVAILABLE',resolved_count:null}});
    }
    throw Error('Unexpected upstream request: '+address);
  };
});

after(()=>{
  globalThis.fetch=originalFetch;
  for(const[k,v]of Object.entries(saved)){if(v===undefined)delete process.env[k];else process.env[k]=v;}
});

function json(body){return new Response(JSON.stringify(body),{status:200});}
function request(method='GET',query={},authenticated=true){return {method,query,body:{},headers:{host:'betting.bridgebox.ai',origin:'https://betting.bridgebox.ai',cookie:authenticated?'boi_access=session-fixture':'','x-vercel-oidc-token':'service-identity-fixture'}};}
function response(){return {statusCode:200,body:null,headers:new Map(),setHeader(k,v){this.headers.set(k,v);return this;},status(c){this.statusCode=c;return this;},json(b){this.body=b;return this;}};}

test('every routed research and private endpoint rejects anonymous access before any upstream call',async()=>{
  for(const[name,handler]of Object.entries(routes)){
    const res=response();await handler(request('GET',{},false),res);
    assert.equal(res.statusCode,401,name);
  }
  assert.deepEqual(calls,[]);
});

test('a member can read shared research telemetry without seeing or requesting subscriber observations',async()=>{
  const res=response();await routes.health(request(),res);
  assert.equal(res.statusCode,200);
  assert.equal(res.body.worker_verified,true);
  assert.ok(res.body.feeds.some(f=>f.name==='nws_KNYC'));
  const privateRow=res.body.feeds.find(f=>f.name==='weather_minutetemp');
  assert.equal(privateRow.state,'NOT_CONFIGURED');
  assert.equal(privateRow.last_source_ts,null);
  assert.equal(JSON.stringify(res.body).includes('PRIVATE_SUBSCRIBER_TIME'),false);
  assert.equal(calls.some(url=>url.includes('weatheredge.bridgebox.ai')),false);
});

test('member agent inventory omits owner account audits and does not use owner exchange credentials',async()=>{
  const res=response();await routes.agents(request(),res);
  assert.equal(res.statusCode,200);
  for(const id of ['11','14'])assert.equal(res.body.agents.find(a=>a.name.includes('-'+id+'-')).status,'PERSONAL_ACCOUNT_REQUIRED');
  assert.equal(JSON.stringify(res.body).includes('PRIVATE_OWNER'),false);
  assert.equal(calls.some(url=>url.includes('kalshi.com')),false);
});

test('member requests cannot use owner WeatherEdge snapshots, subscription tickets, or paid AI review',async()=>{
  for(const [method,query] of [['GET',{view:'weatheredge',city:'nyc',action:'snapshot'}],['POST',{view:'weatheredge',city:'nyc',action:'ticket'}],['POST',{view:'evidence_review'}]]){
    const res=response();await routes.markets(request(method,query),res);
    assert.equal(res.statusCode,403);
  }
  assert.ok(calls.every(url=>url==='https://auth.example.test/auth/v1/user'));
});

test('members cannot view owner account records, change owner credentials, or control execution',async()=>{
  for(const[name,method]of [['portfolio','GET'],['settings/kalshi','GET'],['settings/kalshi','POST'],['kill_switch','POST'],['kill_switch','DELETE'],['orders','POST']]){
    const res=response();await routes[name](request(method),res);
    assert.equal(res.statusCode,403,name);
  }
  assert.ok(calls.every(url=>url==='https://auth.example.test/auth/v1/user'));
});

test('owner bridge fails closed if the production service identity is unavailable',async()=>{
  role='owner';const req=request('GET',{view:'weatheredge',city:'nyc',action:'snapshot'});
  delete req.headers['x-vercel-oidc-token'];
  const res=response();await routes.markets(req,res);
  assert.equal(res.statusCode,503);
  assert.ok(calls.every(url=>url==='https://auth.example.test/auth/v1/user'));
});

test('even with live configuration, an owner cannot bypass the central execution backend',async()=>{
  role='owner';process.env.BOI_MODE='live';process.env.BOI_LIVE_EXECUTION_CONFIRMED='I_UNDERSTAND_REAL_MONEY_IS_AT_RISK';
  const req=request('POST');req.body={ticker:'KXTEST',category:'General',side:'yes',contracts:1,limit_price:'0.20'};
  const res=response();await routes.orders(req,res);
  assert.equal(res.statusCode,503);
  assert.equal(res.body.status,'BACKEND_REQUIRED');
  assert.ok(calls.every(url=>url==='https://auth.example.test/auth/v1/user'));
});
