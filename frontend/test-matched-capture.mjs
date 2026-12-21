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
const {matchedCapture} = await import('./api/_matched.ts').finally(()=>hook.deregister())
const plan = eventPlan('chi', Date.parse('2026-12-20T12:00:00Z'))
const hour = 3600000, now = plan.day.start + 19*hour + 5*60000 // after midnight UTC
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

async function run(t,mode='',extra={}) {
  const state={ai:[],count:0}
  t.mock.method(Date,'now',()=>now)
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    if(url.startsWith('https://weatheredge.bridgebox.ai/'))return Response.json({
      state:'personal_research',station:mode==='wrong'?'KLAX':'KMDW',models:[],errors:[],retrieved:iso(now),
      reports:mode==='cli'?[{date:'2026-12-20',type:'cli',issued:iso(now-10*60000),max_f:45}]:[],
      observation:{time:iso(now-(mode==='stale'?25:3)*60000),temperature_f:41.934,
        high_f:mode==='conflict'?65:46.1234,day:'2026-12-20'}})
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
