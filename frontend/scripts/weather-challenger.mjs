// Offline, exploratory replay. No network, live import, trade sizing or promotion.
// Use only the archived 18Z forecast cycle and a single decision per city-day.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'

export const sources = ['gfs_global', 'ecmwf_ifs025', 'icon_global']
const cities = {nyc:['KXHIGHNY',5], mia:['KXHIGHMIA',5], chi:['KXHIGHCHI',6], lax:['KXHIGHLAX',8]}
const hour = 3600000, day = 24*hour
const sum = xs => xs.reduce((a,b)=>a+b,0)
const avg = xs => sum(xs)/xs.length
const dot = (xs,ys) => sum(xs.map((x,i)=>x*ys[i]))
const quantile = (sorted,p) => sorted[Math.floor((sorted.length-1)*p)]
const iso = t => new Date(t).toISOString()
const timestamp = s => {
  assert(typeof s==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?Z$/.test(s)
    && Number.isFinite(Date.parse(s)) && iso(Date.parse(s)).slice(0,16)===s.slice(0,16), 'Invalid UTC timestamp')
  return Date.parse(s)
}
function strikeInfo(s,high) {
  const {strike_type:type, floor_strike:lo, cap_strike:hi}=s
  if(type==='between' && Number.isInteger(lo) && hi===lo+1)
    return {suffix:'B'+(lo+hi)/2, yes:high>=lo && high<=hi, lower:lo-.5, upper:hi+.5}
  if(type==='less' && lo===null && Number.isInteger(hi))
    return {suffix:'T'+hi, yes:high<hi, lower:-Infinity, upper:hi-.5}
  if(type==='greater' && hi===null && Number.isInteger(lo))
    return {suffix:'T'+lo, yes:high>lo, lower:lo+.5, upper:Infinity}
  throw Error('Unrecognized temperature strike')
}

export function loadArchive() {
  const files=['weather-training.json','sample/model-inputs.json']
  const [a,b]=files.map(f=>readFileSync(new URL(f,import.meta.url)))
  return {training:JSON.parse(a), weather:JSON.parse(b).weather,
    sha256:Object.fromEntries([a,b].map((buf,i)=>[files[i],createHash('sha256').update(buf).digest('hex')]))}
}

export function normalize({training,weather}) {
  const cutoff=timestamp(training.cutoff), seen=new Set()
  assert(training.providerChecked===training.observations.length+training.excluded.length, 'Training counts disagree')
  assert(weather.length>0, 'Missing evaluation contracts')
  function parse(row,testing) {
    const {city,run}=testing?row.features:row
    assert(Object.hasOwn(cities,city),'Unknown station series')
    const [series,offset]=cities[city], t=timestamp(row.asOf)
    const date=iso(t).slice(0,10), midnight=Date.parse(date+'T00:00Z')
    const event=series+'-'+date.slice(2,4)+'JANFEBMARAPRMAYJUNJULAUGSEPOCTNOVDEC'.slice((+date.slice(5,7)-1)*3,+date.slice(5,7)*3)+date.slice(8)
    assert(!seen.has(event),'Duplicate city-day '+event)
    seen.add(event)
    assert(t===midnight+(offset-1)*hour && timestamp(run)===midnight-6*hour,'Cycle or decision mismatch '+event)
    const label=timestamp(testing?row.highSettledAt:row.settledAt)
    assert(Number.isInteger(row.high) && label>=t+25*hour,'Invalid high label '+event)
    const base={city,date,t,label,event,high:row.high,run}
    if(!testing) {
      assert(row.day===date && row.event===event && label<cutoff,'Invalid training identity or cutoff '+event)
      const x=sources.map(id=>row.highs[id])
      assert(x.every(Number.isFinite),'Missing training source '+event)
      return {...base,x}
    }
    const {yesBid,yesAsk,features:{models,strike},ticker,outcome}=row
    assert(t>=cutoff && t<timestamp(row.close) && timestamp(row.close)<=timestamp(row.settledAt)
      && timestamp(row.settledAt)<=label,'Invalid test timing '+event)
    const info=strikeInfo(strike,row.high)
    assert(ticker===event+'-'+info.suffix && outcome===Number(info.yes),'Contract or label mismatch '+event)
    assert([yesBid,yesAsk].every(Number.isFinite) && 0<yesBid && yesBid<yesAsk && yesAsk<1,'Unusable quote '+event)
    assert(models.length===sources.length,'Incorrect model count '+event)
    const x=sources.map(id=>{
      const m=models.find(m=>m.id===id)
      assert(m && Number.isFinite(m.max) && Number.isFinite(m.bias),'Missing model value '+event)
      return Number((m.max-m.bias).toFixed(4))
    })
    return {...base,x,ticker,strike,outcome,mid:(yesBid+yesAsk)/2,yesBid,yesAsk}
  }
  const rows=[...training.observations.map(r=>parse(r,false)), ...weather.map(r=>parse(r,true))]
  return rows.sort((a,b)=>a.t-b.t || a.event.localeCompare(b.event))
}

// Partial pooling of forecast errors with 14 pseudo-days from other stations.
// A diagonal penalty stabilizes collinear sources. Weights are long-only.
export function fitWeather(prior,city) {
  const own=prior.filter(r=>r.city===city), other=prior.filter(r=>r.city!==city)
  assert(own.length>=18 && other.length,'Insufficient historical support')
  const w=own.length/(own.length+14)
  const pool=f=>w*avg(own.map(f))+(1-w)*avg(other.map(f))
  const bias=sources.map((_,i)=>pool(r=>r.high-r.x[i]))
  const cov=bias.map((b,i)=>bias.map((c,j)=>pool(r=>(r.high-r.x[i]-b)*(r.high-r.x[j]-c))))
  const ridge=.15*avg(cov.map((row,i)=>row[i]))+.01
  let best=Infinity, weights
  for(let a=0;a<=20;a++) for(let b=0;b<=20-a;b++) {
    const v=[a/20,b/20,(20-a-b)/20]
    const score=dot(v,cov.map(row=>dot(row,v)))+ridge*dot(v,v)
    if(score<best){best=score;weights=v}
  }
  return {n:own.length,bias,weights,cov}
}

// A deliberately small gradient-boosted residual model, fixed before this replay.
// Fit only to errors produced out of sample by the station ensemble.
function predictors(r) {
  const m=avg(r.x)
  return [m,Math.max(...r.x)-Math.min(...r.x),...r.x.map(x=>x-m)]
}
function boost(previous,target) {
  const x=predictors(target), z=previous.map(r=>r.features)
  const residual=previous.map(r=>r.err.ensemble)
  let adjustment=0
  for(let round=0;round<6;round++) {
    let best=0, split
    for(const [j,cuts] of [[40,55,70,85],[2,4,6],[-2,0,2],[-2,0,2],[-2,0,2]].entries()) {
      for(const cut of cuts) {
        let l=0,r=0,n=0
        for(let i=0;i<z.length;i++) {
          if(z[i][j]<=cut){l+=residual[i];n++}else r+=residual[i]
        }
        if(Math.min(n,z.length-n)<15) continue
        const left=l/n, right=r/(z.length-n), gain=l*left+r*right
        if(gain>best){best=gain;split=v=>v[j]<=cut?left:right}
      }
    }
    if(!split) break
    adjustment+=.15*split(x)
    for(let i=0;i<z.length;i++) residual[i]-=.15*split(z[i])
  }
  return adjustment
}

// Smooth the empirical, prequential high errors with a triangular +/- 1F kernel.
// Half-degree boundaries model rounding to whole F. This is a forecast assumption.
const kernel=x=>x<=-1?0:x>=1?1:x<0?(1+x)**2/2:1-(1-x)**2/2
export function estimate(previous,city,center,method,strike) {
  const {lower,upper}=strikeInfo(strike,0)
  const samples=previous.map(r=>({local:r.city===city,week:r.week,mu:center+r.err[method]}))
  const n=samples.filter(s=>s.local).length, outside=samples.length-n
  assert(n>=12 && outside>=12,'Insufficient calibration observations')
  const distribution=x=>sum(samples.map(s=>(s.local?1:14/outside)*kernel(x-s.mu)))/(n+14)
  function inverse(p) {
    let a=Math.min(...samples.map(s=>s.mu))-1,b=Math.max(...samples.map(s=>s.mu))+1
    for(let i=0;i<30;i++){const m=(a+b)/2;if(distribution(m)<p)a=m;else b=m}
    return (a+b)/2
  }
  // Leave-one-calendar-week-out sensitivity conditional on fitted center.
  // Not a confidence bound and not an execution threshold.
  function probability(skip) {
    let a=0,b=0,l=0,k=0
    for(const s of samples) {
      if(s.week===skip)continue
      const mass=kernel(upper-s.mu)-kernel(lower-s.mu)
      if(s.local){a+=mass;l++} else {b+=mass;k++}
    }
    assert(l && k,'Insufficient block support')
    return (a+14*b/k)/(l+14)
  }
  const p=probability(null)
  const variations=[p,...Array.from(new Set(samples.map(s=>s.week)), probability)]
  return {p,deleteWeekRange:[Math.min(...variations),Math.max(...variations)],center,
    highP05P95:[inverse(.05),inverse(.95)]}
}

export function replay(archive) {
  const all=normalize(archive), history=[], estimates=[]
  for(const row of all) {
    const {city,t,high,x,label}=row
    const prior=all.filter(r=>r.label<t)
    if(prior.filter(r=>r.city===city).length<18) {
      assert(!row.ticker,'Not enough past observations')
      continue
    }
    const fit=fitWeather(prior,city), previous=history.filter(r=>r.label<t)
    const ensemble=dot(fit.weights,x.map((v,i)=>v+fit.bias[i]))
    const centers={...Object.fromEntries(sources.map((id,i)=>[id,x[i]])),mean:avg(x),ensemble}
    if(previous.length>=60) centers.boost=ensemble+boost(previous,row)
    if(row.ticker) {
      const scores={market:{p:row.mid}}
      for(const [name,center] of Object.entries(centers)) {
        const samples=previous.filter(r=>Object.hasOwn(r.err,name))
        scores[name]={...estimate(samples,city,center,name,row.strike),support:samples.length,
          localSupport:samples.filter(r=>r.city===city).length}
      }
      assert(scores.boost,'Missing boosted benchmark')
      const blend=p=>.8*row.mid+.2*p
      scores.hybrid={p:blend(scores.ensemble.p),deleteWeekRange:scores.ensemble.deleteWeekRange.map(blend)}
      estimates.push({...row,asOf:iso(t),labelAvailableAt:iso(label),latestFitLabel:iso(Math.max(...prior.map(r=>r.label))),
        fit,scores,status:'RESEARCH ONLY'})
    }
    history.push({city,label,week:Math.floor(Date.parse(row.date+'T00:00Z')/day/7),
      features:predictors(row),err:Object.fromEntries(Object.entries(centers).map(([k,v])=>[k,high-v]))})
  }
  return estimates
}

// Paired moving-block bootstrap on the full calendar, missing days remain empty.
// All forecasts for the same date stay together. Exploratory, no multiplicity claim.
function deltaInterval(rows,diffs) {
  const d=rows.map(r=>Date.parse(r.date+'T00:00Z')/day)
  const start=Math.min(...d), days=Array.from({length:Math.max(...d)-start+1},()=>[])
  d.forEach((dt,i)=>days[dt-start].push(diffs[i]))
  assert(days.length>=14,'Insufficient calendar span')
  let seed=314159265
  const random=()=>{seed=(Math.imul(1664525,seed)+1013904223)>>>0;return seed/4294967296}
  const stats=[]
  for(let trial=0;trial<3000;trial++){
    const sample=[]
    for(let i=0;i<days.length;i+=7) {
      const j=Math.floor(random()*days.length)
      for(let k=0;k<7 && i+k<days.length;k++) sample.push(...days[(j+k)%days.length])
    }
    if(sample.length) stats.push(avg(sample))
  }
  stats.sort((a,b)=>a-b)
  return [quantile(stats,.025),quantile(stats,.975)]
}

export function compare(rows,bootstrap=true) {
  const stats={}
  for(const method of Object.keys(rows[0].scores)) {
    const p=rows.map(r=>r.scores[method].p)
    assert(p.every(v=>Number.isFinite(v)&&v>=0&&v<=1),'Probability out of bounds')
    const brier=rows.map((r,i)=>(p[i]-r.outcome)**2)
    const delta=rows.map((r,i)=>brier[i]-(r.mid-r.outcome)**2)
    const logLoss=rows.map((r,i)=>-Math.log(Math.max(1e-12,r.outcome?p[i]:1-p[i])))
    const bins=[]
    for(let j=0;j<5;j++){
      const bin=rows.filter((r,i)=>Math.min(4,Math.floor(5*p[i]))===j)
      if(bin.length) bins.push({from:j/5,n:bin.length,p:avg(bin.map(r=>r.scores[method].p)),yes:avg(bin.map(r=>r.outcome))})
    }
    stats[method]={n:p.length,brier:avg(brier),logLoss:avg(logLoss),deltaBrier:avg(delta),
      calibrationMAE:sum(bins.map(b=>b.n*Math.abs(b.p-b.yes)))/p.length,
      ...(bootstrap?{deltaBrier95:deltaInterval(rows,delta),bins}:{}),
      ...(rows[0].scores[method].center===undefined?{}:{
        centerMAE:avg(rows.map(r=>Math.abs(r.scores[method].center-r.high))),
        high90Coverage:avg(rows.map(r=>{
          const [a,b]=r.scores[method].highP05P95
          return Number(r.high>=Math.round(a) && r.high<=Math.round(b))
        }))
      })}
  }
  return stats
}

export function report(archive,rows) {
  const group=key=>Object.fromEntries(Array.from(new Set(rows.map(key)),k=>[k,compare(rows.filter(r=>key(r)===k),false)]))
  return {version:'offline-station-v1',status:'RESEARCH ONLY',promotion:false,sha256:archive.sha256,
    training:archive.training.observations.length,excluded:archive.training.excluded.map(r=>r.event),
    evaluation:rows.length,days:new Set(rows.map(r=>r.date)).size,from:rows[0].date,through:rows.at(-1).date,sources,
    caveats:[
      'Previously inspected retrospective sample. No verified publication times, full books, costs, fills or executable value.',
      'Single selected contract per city-day, fixed prior 18Z cycle. No intraday or multi-horizon validation.',
      'Conditional empirical high distributions use a triangular kernel and a whole-degree rounding assumption.',
      'Delete-week sensitivity is conditional on the fitted center. Hybrid is 80% market and 20% ensemble.',
      'Paired Brier deltas versus midpoint use 3000 circular seven-calendar-day block samples. Descriptive intervals only.',
      'Only log loss is clipped at 1e-12. Calibration MAE uses five equal-width bins.'
    ],
    overall:compare(rows),byCity:group(r=>r.city),byMonth:group(r=>r.date.slice(0,7))}
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  const args=process.argv.slice(2)
  assert(!args.length || (args.length===2 && args[0]==='--details'),'Usage: node scripts/weather-challenger.mjs [--details new-file.json]')
  const archive=loadArchive(), rows=replay(archive), summary=report(archive,rows)
  if(args.length) writeFileSync(args[1],JSON.stringify({summary,rows},null,2)+'\n',{flag:'wx'})
  console.log(JSON.stringify(summary,null,2))
}
