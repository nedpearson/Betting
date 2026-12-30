import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { build } from 'esbuild';

// Keep the deployed portfolio route and actual owner guard. Stub signing,
// both network providers, unrelated handlers and all configuration.
const compiled = await build({
  stdin:{resolveDir:process.cwd(),contents:
    "export {default as route} from './api/portfolio.ts'; export {settledWeather} from './api/_weather_results.ts';"},
  platform:'node',format:'esm',write:false,bundle:true,
  define:{'process.env.NODE_ENV':'"test"','process.env.BOI_MEMBER_GATE':JSON.stringify('x'.repeat(44)),
    'process.env.BOI_AUTH_PUBLISHABLE_KEY':'"fixture"','process.env.BOI_AUTH_URL':'"https://test.supabase.co"'},
  plugins:[{name:'offline',setup(b){
    b.onResolve({filter:/\/_((client_)?kalshi|owner_portfolio|watch_store)\.js$/},()=>({path:'stub',namespace:'fixture'}));
    b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:`
      export const kalshiClientAllowed=()=>true;
      export const getKalshiCredentials=(...args)=>args.length ? null : {keyId:'fixture',privateKeyPem:'server-only'};
      export const signKalshiHeaders=(method,path,id,key)=>({'signed':method + path, 'test-key':key});
      export const watchOwner=()=>{throw Error('Unexpected watch operation')};
      export default ()=>{throw Error('Unexpected request for account data')};
    `}));
  }}],
});
const {route,settledWeather}=await import('data:text/javascript;base64,'+Buffer.from(compiled.outputFiles[0].text).toString('base64'));
const ny='KXHIGHNY-24DEC23', chi='KXHIGHCHI-24DEC23', mia='KXHIGHMIA-24DEC25';
const market=(ticker,pnl,fees)=>({ticker,realized_pnl_dollars:pnl,fees_paid_dollars:fees,position_fp:'0.00'});
const event=(event_ticker,pnl,fees)=>({event_ticker,realized_pnl_dollars:pnl,fees_paid_dollars:fees});
const first={
  event_positions:[event(ny,'0.009999','0.0100'),{event_ticker:'KXBTC-OTHER'}],
  market_positions:[market(ny+'-B36.5','-0.490001','0.002'),market(ny+'-T40','0.5','0.008'),{ticker:'KXBTC-OTHER-T30'}],
  cursor:'a&b',
};
const last={
  event_positions:[event(chi,'4.01','0.0100'),event(mia,'0.01','0.01')],
  market_positions:[market(chi+'-B-2.5','4.01','0.01'),market(mia+'-T72','0.01','0.01')],cursor:'',
};
const accountPath='https://external-api-read.kalshi.com/trade-api/v2/portfolio/positions?settlement_status=settled&count_filter=total_traded&limit=100';

function request(t, pages) {
  const reads=[];
  let role='owner';
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    if(url==='https://test.supabase.co/rest/v1/rpc/boi_member') {
      assert.equal(JSON.parse(opts.body).op,'session');
      return Response.json({id:'fixture',role});
    }
    reads.push({url,opts});
    return Response.json(pages.shift() ?? {error:'private upstream details'});
  });
  async function invoke(user='owner',query={results:'weather'},method='GET') {
    role=user;
    const headers={host:'localhost:3000',origin:'http://localhost:3000',cookie:user?'boi_access=mock':'',
      'x-kalshi-private-key':'untrusted'};
    const result={headers:{}};
    await route({headers,method,query},{
      setHeader(k,v){result.headers[k]=v},status(status){result.status=status;return this},json(data){result.data=data},
    });
    return result;
  }
  return {reads,invoke};
}

test('settled results are owner-only and have no write or watch mode',async t=>{
  const {reads,invoke}=request(t,[]);
  assert.equal((await invoke(null)).status,401);
  assert.equal((await invoke('client')).status,403);
  assert.equal((await invoke('client',{results:'weather-payoffs'})).status,403);
  assert.equal((await invoke('owner',{results:'weather-payoffs'},'POST')).status,405);
  assert.equal((await invoke('owner',{results:'weather',watch:'paper'})).status,400);
  assert.equal((await invoke('owner',{results:'weather',cursor:'override'})).status,400);
  assert.equal((await invoke('owner',undefined,'POST')).status,405);
  assert.equal(reads.length,0);
});

test('payoffs use net city-days across pages, never gross wins or individual winning brackets',async t=>{
  const {invoke,reads}=request(t,[first,last]);
  const {status,data}=await invoke('owner',{results:'weather-payoffs'});
  assert.equal(status,200);
  assert.equal(reads.length,2);
  assert.deepEqual(data.payoffs,{gains:4000000,losses:1,best:4000000,worst:1,feeFlips:2});
  assert.equal(data.netMicros,data.payoffs.gains-data.payoffs.losses);
  assert.equal(JSON.stringify(data).includes('KXHIGH'),false);
});

test('multiple winning days can still lose money, with flat and missing samples kept distinct',async()=>{
  const rows=[[ny,'3.50','0.50'],[chi,'4.50','0.50'],[mia,'-9.00','1.00']];
  const r=await settledWeather(async()=>({
    event_positions:rows.map(([t,p,f])=>event(t,p,f)),
    market_positions:rows.map(([t,p,f])=>market(t+'-T50',p,f)),
  }));
  assert.deepEqual([r.positive,r.negative,r.flat,r.netMicros],[2,1,0,-3000000]);
  assert.deepEqual(r.payoffs,{gains:7000000,losses:10000000,best:4000000,worst:10000000,feeFlips:0});
  const empty=await settledWeather(async()=>({market_positions:[],event_positions:[]}));
  assert.deepEqual(empty.payoffs,{gains:0,losses:0,best:0,worst:0,feeFlips:0});
});

test('sum each city-day once across pages, including fully exited positions, with fees deducted once',async t=>{
  const {reads,invoke}=request(t,[first,last]);
  const {headers,status,data}=await invoke();
  assert.equal(status,200);
  assert.match(headers['Cache-Control'],/private, no-store/);
  assert.deepEqual(reads.map(r=>r.url),[accountPath,accountPath+'&cursor=a%26b']);
  for(const {opts} of reads){
    assert.equal(opts.method,'GET');
    assert.equal(opts.cache,'no-store');
    assert.equal(opts.redirect,'error');
    assert.equal(opts.credentials,'omit');
    assert.deepEqual(opts.headers,{signed:'GET/trade-api/v2/portfolio/positions','test-key':'server-only'});
  }
  const {checkedAt,...summary}=data;
  assert.ok(Number.isFinite(Date.parse(checkedAt)));
  assert.deepEqual(summary,{positions:4,positive:1,negative:1,flat:1,first:'2024-12-23',last:'2024-12-25',
    realizedMicros:4029999,feesMicros:30000,netMicros:3999999});
  assert.deepEqual((await invoke()).data,{ok:false});
});

test('zero events is distinct from truncated pages, duplicates, malformed amounts and mismatched totals',async()=>{
  const empty=await settledWeather(async()=>({market_positions:[],event_positions:[],cursor:''}));
  assert.equal(empty.positions,0);
  assert.equal(empty.first,null);
  for(const broken of [
    {},{...last,error:'bad'},{...last,cursor:null},{...last,market_positions:[]},{...last,event_positions:[]},
    {...last,market_positions:[...last.market_positions,last.market_positions[0]]},
    {...last,event_positions:[...last.event_positions,last.event_positions[0]]},
    {...last,market_positions:[last.market_positions[0],market(mia+'-T72','-0.01','0.01')]},
    {...last,event_positions:[event('KXHIGHNY-24FEB31','0','0')]},
    ...[null,0.01,'1e5','0.0100001',''].map(x=>({...last,event_positions:[last.event_positions[0],event(mia,x,'0.01')]})),
  ]) await assert.rejects(settledWeather(async()=>broken));
  await assert.rejects(settledWeather(async()=>first));
  const pages=[first,{...last,cursor:first.cursor}];
  await assert.rejects(settledWeather(async()=>pages.shift()));
  let calls=0;
  await assert.rejects(settledWeather(async()=>({event_positions:[{event_ticker:'OTHER-'+ ++calls}],
    market_positions:[{ticker:'OTHER-'+calls+'-T3'}],cursor:String(calls)})));
  assert.equal(calls,50);
});

test('manual checks only, forget the report and discard in-flight results on account changes',async()=>{
  const compiled=await build({
    entryPoints:['src/components/WeatherResults.tsx'],platform:'node',jsx:'automatic',
    define:{'process.env.NODE_ENV':'"production"'},format:'iife',globalName:'ui',write:false,bundle:true,
    plugins:[{name:'hooks',setup(b){
      b.onResolve({filter:/^react$/},()=>({path:'hooks',namespace:'fixture'}));
      b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:`
        export const useRef=n=>({current:n}), useState=n=>[n,v=>updates.push(v)], useEffect=f=>{window.cleanup=f()};
      `}));
    }}],
  });
  const window=Object.assign(new EventTarget(),{setTimeout,clearTimeout}), updates=[];
  const report=await settledWeather(async()=>last);
  let delayed, calls=0;
  const fetch=async(url,opts)=>{
    assert.equal(url,'/api/portfolio?results=weather-payoffs');
    assert.equal(opts.cache,'no-store');
    if(++calls===2) await new Promise(resolve=>delayed=resolve);
    return Response.json(calls===3 ? {...report,netMicros:0} :
      calls===4 ? {...report,payoffs:{...report.payoffs,gains:0}} : report);
  };
  const tree=runInNewContext(compiled.outputFiles[0].text+'\nui.WeatherResults()', {window,updates,fetch,AbortController});
  const click=tree.props.children[0].props.children[1].props.onClick;
  assert.equal(calls,0);
  await click();
  assert.deepEqual(updates.slice(-2),[report,'idle']);
  window.dispatchEvent(new Event('boi:identity-changed'));
  assert.deepEqual(updates.slice(-2),[null,'idle']);
  const pending=click();
  window.dispatchEvent(new Event('boi:identity-changed'));
  delayed();
  await pending;
  assert.deepEqual(updates.slice(-2),[null,'idle']);
  await click();
  assert.deepEqual(updates.slice(-2),[null,'failed']);
  await click();
  assert.deepEqual(updates.slice(-2),[null,'failed']);
  window.cleanup();
});
