import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdir, mkdtemp, readFile, rm, stat, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {digest,eventPlan,iso,ladder} from './scripts/live-evidence.mjs'
import {MODEL,PROMPT_VERSION} from './api/_astra.mjs'
import {finalize,importDecisions,saveStudy} from './scripts/matched-results.mjs'
import {matchedStudy} from './scripts/matched-study.mjs'

function fixture(day=1) {
  const plan = eventPlan('chi',Date.UTC(2026,0,day))
  const at = plan.day.end-3600000 // Still the prior local climate day after UTC midnight.
  const markets = [44,45,47,49,51,52].map((v,i)=>{
    const first = i===0, last = i===5
    const term = first ? 'less than 45' : last ? 'greater than 52' : 'between '+v+'-'+(v+1)
    const suffix = first ? 'T45' : last ? 'T52' : 'B'+(v+0.5)
    return {ticker:plan.event+'-'+suffix,event_ticker:plan.event,market_type:'binary',
      strike_type:first?'less':last?'greater':'between',floor_strike:first?null:v,cap_strike:last?null:v+1,
      close_time:iso(plan.day.end-60000),status:'finalized',result:i===1?'yes':'no',
      settlement_ts:iso(plan.day.end+60000),expiration_value:'46.00',
      rules_primary:'If the maximum temperature recorded at Chicago (CLIMDW) for '+plan.dateLabel+', is '+term+
        '° fahrenheit according to The Weather Company, then the market resolves to Yes.'}
  })
  const contracts = ladder(plan,{markets}), rulesHash=digest(contracts)
  const rows = contracts.map(c=>({type:'decision',ticker:c.ticker,asOf:iso(at),close:c.close,station:'KMDW',
    model:MODEL,prompt:PROMPT_VERSION,version:'weather-comparison-v1',review:'clear',publicInputHash:digest('public'),
    rulesHash,reviewedAt:iso(at-5000),minuteAt:iso(at-60000),quoteAt:iso(at-1000),
    yesBid:0.12,yesAsk:0.14,probs:{minutetemp:1/6,astra:1/6,hybrid:1/6}}))
  return {markets,rows}
}

test('import new downloads, settle publicly across UTC rollover, preserve prior labels and refuse overwrites',async t=>{
  const folder = await mkdtemp(join(tmpdir(),'matched-'))
  t.after(()=>rm(folder,{recursive:true,force:true}))
  const inbox = join(folder,'exports'), prior = join(folder,'private.jsonl'), file = join(inbox,'download.jsonl')
  await mkdir(inbox)
  const {rows,markets} = fixture()
  const put = rows=>writeFile(file,rows.map(r=>JSON.stringify(r)+'\n').join(''))
  await put(rows)
  const requests = []
  t.mock.method(globalThis,'fetch',async (url,opts)=>{
    assert.equal(opts.credentials,'omit')
    assert.equal(opts.redirect,'error')
    requests.push(url)
    return Response.json({markets})
  })
  const data = await importDecisions(inbox)
  assert.deepEqual(data,rows)
  const complete = await finalize(data)
  assert.equal(complete.length,12)
  assert.deepEqual(complete.slice(0,6),rows)
  assert.deepEqual(complete.slice(6).map(r=>r.outcome),[0,1,0,0,0,0])
  assert.equal(matchedStudy(complete,'2026-01-01').holdout.matched,6)
  assert.deepEqual(await finalize(complete),complete)
  assert.deepEqual(requests,['https://external-api.kalshi.com/trade-api/v2/markets?event_ticker=KXHIGHCHI-26JAN01&limit=100'])
  await saveStudy(complete,prior)
  if (process.platform !== 'win32') assert.equal((await stat(prior)).mode & 0o777,0o600)
  await assert.rejects(saveStudy(complete,prior),{code:'EEXIST'})
  const before = await readFile(prior,'utf8')
  await assert.rejects(importDecisions(inbox,prior),/Duplicate/)
  await put(fixture(2).rows)
  const more = await importDecisions(inbox,prior)
  assert.equal(more.length,18)
  assert.deepEqual(more.filter(r=>r.type==='result'),complete.slice(6))
  assert.equal(await readFile(prior,'utf8'),before)
  await put(rows.slice(1))
  await assert.rejects(importDecisions(inbox),/six-bracket/)
})

test('reject mixed inputs, partial distributions, invalid ladders and duplicate decisions before lookup',async t=>{
  const network = t.mock.method(globalThis,'fetch',async ()=>{ throw Error('Unexpected network') })
  for (const alter of [r=>r.pop(), r=>r[1]=r[0], r=>r[2].asOf=iso(Date.parse(r[2].asOf)+1),
    r=>r[2].probs.astra=null, r=>r[3].probs.hybrid=0.9, r=>r[3].rulesHash=digest('other'),
    r=>r[0].station='KORD', r=>r[1].ticker=r[1].ticker.replace('45.5','23.5'),
    r=>r.forEach(x=>x.review='conflict')]) {
    const {rows}=fixture()
    alter(rows)
    await assert.rejects(finalize(rows))
  }
  assert.equal(network.mock.callCount(),0)
})

test('pending brackets stay pending, rule drift or contradictory official results fail closed',async t=>{
  const {rows,markets}=fixture()
  const listing = {markets}
  t.mock.method(globalThis,'fetch',async ()=>Response.json(listing))
  markets[0].status='closed'
  assert.deepEqual(await finalize(rows),rows)
  for (const change of [{rules_secondary:'new'},{result:'yes'},{expiration_value:'47'},{settlement_ts:rows[0].asOf}]) {
    listing.markets=fixture().markets
    Object.assign(listing.markets[0],change)
    await assert.rejects(finalize(rows))
  }
  listing.markets=fixture().markets
  const records = await finalize(rows)
  await assert.rejects(finalize(records.slice(0,-1)),/Incomplete/)
  records.at(-1).high = 47
  await assert.rejects(finalize(records),/inconsistent/)
})
