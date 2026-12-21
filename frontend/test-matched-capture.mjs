import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { matchedStudy } from './scripts/matched-study.mjs'
import { eventPlan, iso, digest, ladder } from './scripts/live-evidence.mjs'

const hook = registerHooks({resolve(name, ctx, next) {
  try { return next(name,ctx) } catch(e) {
    if (e.code === 'ERR_MODULE_NOT_FOUND' && name.endsWith('.js')) return next(name.slice(0,-3)+'.ts',ctx)
    throw e
  }
}})
const {guidance} = await import('./api/_outlook.ts')
const {matchedCapture} = await import('./api/_matched.ts').finally(()=>hook.deregister())
const plan = eventPlan('chi', Date.parse('2026-12-20T12:00:00Z'))
const hour = 3600000, initial = plan.day.start + 19*hour + 5*60000 // after midnight UTC
let now=initial
function markets() {
  return [44,45,47,49,51,52].map((v,i) => {
    const term = i===0 ? 'less than 45' : i===5 ? 'greater than 52' : 'between '+v+'-'+(v+1)
    const suffix = i===0 ? 'T45' : i===5 ? 'T52' : 'B'+(v+0.5)
    return {ticker:plan.event+'-'+suffix,market_type:'binary',event_ticker:plan.event,status:'active',
      strike_type:i===0?'less':i===5?'greater':'between',floor_strike:i===0?null:v,cap_strike:i===5?null:v+1,
      open_time:iso(now-86400000),close_time:iso(plan.day.end-60000),
      rules_primary:'If the maximum temperature recorded at Chicago (CLIMDW) for Dec 20, 2026, is '+term+
        '° fahrenheit according to The Weather Company, then the market resolves to Yes.'}
  })
}

function openModels(){
  const time=Array.from({length:5},(_,i)=>iso(plan.day.start+(i+19)*hour).slice(0,16))
  const hourly={time}, hourly_units={}
  for(const [id,value] of [['gfs_global',46],['gfs_seamless',46],['icon_global',47],['ecmwf_ifs025',48]]){
    hourly['temperature_2m_'+id]=time.map(()=>value)
    hourly_units['temperature_2m_'+id]='°F'
  }
  return {latitude:plan.city.lat,longitude:plan.city.lon,utc_offset_seconds:0,hourly,hourly_units}
}
function samples(){
  return Array.from({length:20},(_,i)=>{
    const time=plan.day.start+i*hour
    return {icaoId:'KMDW',obsTime:time/1000,receiptTime:iso(time+1000),temp:8,metarType:'METAR',qcField:6,
      rawOb:'METAR KMDW '+iso(time).slice(8,16).replace(/[:T]/g,'')+'Z AUTO 02008KT 10SM 08/M01 RMK AO2 T00801010'}
  })
}
const score={model:'DWD ICON',days:30,high_mae:1.1234567,high_bias:-0.359867}
async function run(t,mode='',extra={}) {
  // Distinct simulated clock minutes preserve the production review limit.
  now=initial+(extra.query?.mode==='outlook'?60000:0)
  const state={ai:[],count:0}
  t.mock.method(Date,'now',()=>now)
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    if(url.startsWith('https://api.open-meteo.com/')){
      assert.equal(extra.query?.mode,'outlook')
      return mode==='offline'?new Response('',{status:503}):Response.json(openModels())
    }
    if(url.startsWith('https://aviationweather.gov/')){
      assert.equal(extra.query?.mode,'outlook')
      return Response.json(mode==='uncorroborated'?[]:samples())
    }
    if(url.startsWith('https://weatheredge.bridgebox.ai/'))return Response.json({
      state:'personal_research',station:mode==='wrong'?'KLAX':'KMDW',models:[],errors:[],retrieved:iso(now),
      scores:[score],reports:mode==='cli'?[{date:'2026-12-20',type:'cli',issued:iso(now-10*60000),max_f:45}]:[],
      observation:{time:iso(now-(mode==='stale'?25:3)*60000),temperature_f:41.934,
        high_f:mode==='conflict'?65:46.1234,day:'2026-12-20'}})
    if(url.includes('/observations?') && ['metar','uncorroborated'].includes(mode))return new Response('',{status:403})
    if(url.includes('/observations?')) return Response.json({features:Array.from({length:20},(_,i)=>({
      properties:{station:'https://api.weather.gov/stations/KMDW',timestamp:iso(now-60000-i*hour),
        temperature:{unitCode:'wmoUnit:degC',qualityControl:'V',value:8}}
    })).filter((_,i)=>mode!=='gap'||i!==3)})
    if(url.includes('/forecast/hourly'))return Response.json({properties:{updateTime:iso(now-hour),
      periods:Array.from({length:24},(_,i)=>({startTime:iso(plan.day.start+i*hour),temperature:47,temperatureUnit:'F'}))}})
    if(url==='https://api.openai.com/v1/responses'){
      state.ai.push(opts.body)
      if(mode==='quota')return Response.json({error:{code:'insufficient_quota'}},{status:429})
      const v={reason:mode==='reject'?'incompatible_evidence':'usable',summary:'Summary',challenge:'Check',
        checks:['Verify'],sources:[1],limitations:'Fixture'}
      return Response.json({status:'completed',output:[{content:[{type:'output_text',text:JSON.stringify(v)}]}]})
    }
    if(url.endsWith('/orderbook?depth=1'))return Response.json({ticker:mode==='wrongBook'?'WRONG':undefined,
      orderbook_fp:{yes_dollars:[['0.2100','1']],no_dollars:[['0.7600','1']]}},
      {headers:{date:new Date(now).toUTCString(),age:mode==='aged'?'1':'0'}})
    if(url.includes('/markets?event_ticker=')){
      const data=markets()
      if(++state.count===2 && mode==='revision')data[1].rules_secondary='Changed'
      return Response.json({markets:data,cursor:''})
    }
    throw Error('Unexpected URL')
  })
  const host='betting.bridgebox.ai'
  const req={method:'POST',query:{city:'chi'},headers:{host,origin:'https://'+host,'x-vercel-oidc-token':'test-service-token'},...extra}
  const res={setHeader(){},status(code){state.code=code;return this},json(d){state.body=d}}
  await matchedCapture(req,res,{BOI_AI_REVIEW_ENABLED:'true',OPENAI_API_KEY:'test-key'})
  return state
}

test('owner capture freezes one matching six-bracket climate day across UTC midnight',async t=>{
  const {code,ai,body}=await run(t)
  assert.equal(code,200)
  assert.equal(body.event,plan.event)
  assert.equal(body.review,'clear')
  assert.equal(ai.length,1)
  assert.doesNotMatch(ai[0],/46\.1234|41\.934|test-service-token|test-key/)
  assert.equal(body.records.length,6)
  for (const k of ['minutetemp','astra','hybrid']) {
    const sum=body.records.reduce((a,r)=>a+r.probs[k],0)
    assert.ok(Math.abs(sum-1)<1e-6)
  }
  assert.ok(body.records.every(r=>r.rulesHash===digest(ladder(plan,{markets:markets()})) && r.yesAsk===0.24 && r.yesBid===0.21))
  const results=matchedStudy(body.records,'2026-12-01',now)
  assert.equal(results.holdout.coverage.hybrid.available,6)
  assert.equal(results.holdout.matched,0)
})
test('a rounded high conflict with the CLI suppresses both private estimates across all brackets',async t=>{
  const {code,body,ai}=await run(t,'cli')
  assert.equal(code,200)
  assert.equal(body.minuteConflict,true)
  assert.equal(body.records.length,6)
  assert.doesNotMatch(ai[0],/46\.1234|41\.934|minuteConflict|minuteTemp/i)
  for(const row of body.records){
    assert.equal(row.probs.minutetemp,null)
    assert.equal(row.probs.hybrid,null)
    assert.ok(Number.isFinite(row.probs.astra))
  }
})
for(const mode of ['quota','reject','stale','wrong','conflict','gap','aged','wrongBook','revision']){
  test('preserve missing evidence for '+mode,async t=>{
    const {code,body,ai}=await run(t,mode)
    if(mode==='revision')return assert.equal(code,502)
    assert.equal(code,200)
    if(mode==='gap')assert.equal(ai.length,0)
    if(mode==='quota')assert.equal(body.review,'insufficient_quota')
    for(const r of body.records){
      if(['aged','wrongBook'].includes(mode)){
        assert.equal(r.yesAsk,null);assert.equal(r.yesBid,null);assert.equal(r.quoteAt,null)
      }else{
        assert.equal(r.probs.hybrid,null)
        assert.equal(r.probs.astra===null,['quota','reject','gap'].includes(mode))
        assert.equal(r.probs.minutetemp===null,['wrong','stale'].includes(mode))
      }
    }
    matchedStudy(body.records,'2026-12-01',now)
  })
}
for(const [extra,status] of [[{method:'GET'},405],[{headers:{}},403],[{query:{city:'den'}},400]]) {
  test('reject before fetching with HTTP '+status,async t=>{
    const out=await run(t,'',extra)
    assert.equal(out.code,status)
    assert.equal(out.count,0)
    assert.equal(out.ai.length,0)
  })
}

test('model groups require a matched location and three complete producers with GMT and Fahrenheit',()=>{
  const forecast=guidance(plan,openModels(),now,[score])
  assert.deepEqual([forecast.models,forecast.families,forecast.weighted],[4,3,1])
  assert.equal(guidance(plan,openModels(),now,[score,score]).weighted,0)
  for(const change of [{days:31},{high_mae:-1},{high_bias:4},{days:9},{model:'unknown'}])
    assert.equal(guidance(plan,openModels(),now,[{...score,...change}]).weighted,0)
  const bad=openModels()
  bad.hourly.temperature_2m_icon_global.pop()
  for(const feed of [bad,{...openModels(),longitude:0},{...openModels(),utc_offset_seconds:3600},
    {...openModels(),hourly_units:{}},null]) assert.equal(guidance(plan,feed,now),null)
})
for(const mode of ['normal','metar','cli','quota','reject','offline','stale','conflict','uncorroborated','wrongBook']){
  test('owner sweep checks each probability and keeps the public prompt independent · '+mode,async t=>{
    const {body,code,ai}=await run(t,mode,{query:{city:'chi',mode:'outlook'}})
    assert.equal(code,200)
    const held={cli:'conflict',quota:'unreviewed',reject:'unreviewed',offline:'missing_forecast',stale:'missing_high',
      conflict:'conflict',uncorroborated:'missing_high'}
    assert.equal(body.outlook.status,held[mode]??'ready')
    assert.equal(ai.length,mode==='uncorroborated'?0:1)
    assert.doesNotMatch(ai.join(''),/46\.1234|41\.934|0\.359867|1\.1234567|test-service-token|test-key|minuteTemp/i)
    if(!['offline','uncorroborated'].includes(mode)) assert.match(ai[0],/Open-Meteo/)
    if(mode==='metar'){
      assert.equal(body.review,'public_inputs_missing')
      assert.equal(body.outlook.review,'clear')
      assert.equal(body.outlook.corroboration,'METAR')
      assert.ok(body.records.every(r=>r.probs.astra===null && r.probs.hybrid===null))
    }
    if(mode==='wrongBook')assert.ok(body.records.every(r=>r.yesBid===null&&r.yesAsk===null))
    assert.equal(body.records.length,6)
    for(const r of body.records){
      assert.equal(r.version,'weather-outlook-v1')
      assert.equal(r.outlookStatus,body.outlook.status)
      assert.equal(r.outlookReview,body.outlook.review)
      assert.equal(r.probs.outlook,body.outlook.brackets.find(b=>b.ticker===r.ticker)?.yes??null)
      assert.equal(r.probs.outlook===null,!!held[mode])
    }
    if(!held[mode]){
      assert.equal(body.outlook.weighted,1)
      assert.equal(body.outlook.families,3)
      assert.ok(Math.abs(body.records.reduce((n,r)=>n+r.probs.outlook,0)-1)<1e-8)
    }
    assert.equal(matchedStudy(body.records,'2026-12-01',now).holdout.coverage.outlook.available,held[mode]?0:6)
  })
}
test('an unknown forecast mode cannot start provider requests',async t=>{
  const {code,count,ai}=await run(t,'',{query:{city:'chi',mode:'unknown'}})
  assert.deepEqual([code,count,ai.length],[400,0,0])
})
