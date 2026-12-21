// Offline only. Node 24 from frontend: node scripts/quarter-forecast.mjs data/quarters --write
import {writeFile} from 'node:fs/promises'
import {pathToFileURL} from 'node:url'
import {bookAt,replay} from './quarter-history.mjs'
import {forecastKey,fromCell} from '../src/quarterForecast.ts'

const day=86400, start=Date.parse('2026-10-26T00:00Z')/1000, end=start+56*day
const date=t=>new Date(t*1000).toISOString().slice(0,10)
const sum=(xs,f)=>xs.reduce((a,b)=>a+f(b),0)
const round=x=>Number(x.toFixed(9))

// A market appears at most once per clock and cell. Only earlier verified
// settlements enter a fold, including when the preceding day settles late.
export function fitCells(rows,cutoff) {
  const groups=new Map()
  for(const r of rows) {
    if(!(r.open<cutoff && r.settled<cutoff)) continue
    if(!groups.has(r.key)) groups.set(r.key,new Map())
    const groupsByDay=groups.get(r.key)
    if(!groupsByDay.has(r.day)) groupsByDay.set(r.day,{n:0,w:0,ticks:0})
    const b=groupsByDay.get(r.day)
    b.n++
    b.w+=r.side==='YES'?r.y:1-r.y
    b.ticks+=Math.round((r.side==='YES'?r.mid:1-r.mid)*20000)
  }
  const cells={}
  for(const [key,group] of groups) {
    const days=[...group.values()], k=days.length, n=sum(days,d=>d.n)
    if(n<30 || k<10) continue
    const wins=sum(days,d=>d.w), ticks=sum(days,d=>d.ticks)
    const bias=(wins-ticks/20000)/n
    const ss=sum(days,d=>(d.w-d.ticks/20000-d.n*bias)**2)
    const se=Math.sqrt(ss*k/(k-1))/n
    cells[key]=[n,wins,k,ticks,Math.round(se*1e6)]
  }
  return cells
}

const loss=(p,y)=>-Math.log(y?p:1-p)
export function scoreFold(rows,cutoff) {
  const cells=fitCells(rows,cutoff), scores=[]
  let eligible=0
  for(const r of rows) {
    if(r.open<cutoff || r.open>=cutoff+7*day) continue
    eligible++
    const estimate=fromCell(cells[r.key],r.mid,r.side)
    if(!estimate) continue
    const {yes}=estimate
    scores.push({day:r.day,ticker:r.ticker,series:r.series,minute:r.minute,
      brier:(yes-r.y)**2,marketBrier:(r.mid-r.y)**2,
      logLoss:loss(yes,r.y),marketLogLoss:loss(r.mid,r.y)})
  }
  return {scores,eligible}
}

function summary(rows) {
  const avg=k=>rows.length?round(sum(rows,r=>r[k])/rows.length):null
  return {n:rows.length,contracts:new Set(rows.map(r=>r.ticker)).size,days:new Set(rows.map(r=>r.day)).size,
    brier:avg('brier'),marketBrier:avg('marketBrier'),logLoss:avg('logLoss'),marketLogLoss:avg('marketLogLoss')}
}

// Jointly resample dates across assets AND clocks. Intervals describe the
// fixed held-out predictions, not model refitting or live execution.
function intervals(scores) {
  const days=Array.from({length:35},()=>[0,0,0])
  for(const r of scores) {
    const d=days[r.day-21]
    d[0]++
    d[1]+=r.brier-r.marketBrier
    d[2]+=r.logLoss-r.marketLogLoss
  }
  if(days.filter(d=>d[0]).length<18) throw Error('Insufficient calendar coverage')
  let seed=20261221
  const b=[],l=[]
  for(let i=0;i<4000;i++) {
    let n=0,db=0,dl=0
    for(let j=0;j<35;j+=3) {
      seed=(Math.imul(1664525,seed)+1013904223)>>>0
      const index=Math.floor(35*seed/4294967296)
      for(let k=0;k<3 && j+k<35;k++) {
        const d=days[(index+k)%35]
        n+=d[0];db+=d[1];dl+=d[2]
      }
    }
    if(!n) throw Error('Empty block sample')
    b.push(db/n);l.push(dl/n)
  }
  const range=xs=>{xs.sort((a,b)=>a-b);return [round(xs[99]),round(xs[3899])]}
  return {brierDelta95:range(b),logLossDelta95:range(l)}
}

export async function build(folder) {
  const rows=[], tickers=new Set(), fingerprints=[]
  let latest=0, quoted=0
  for(const through of ['2026-11-22','2026-12-20']) {
    const history=await replay(through,folder,true,({open,close,series,ticker,outcome:y,available},bars)=>{
      if(tickers.has(ticker)) throw Error('Repeated market')
      tickers.add(ticker)
      const settled=Date.parse(available)/1000
      latest=Math.max(latest,settled)
      for(let minute=1;minute<=14;minute++) {
        const quote=bookAt(bars,close-60*minute)
        if(!quote)continue
        quoted++
        if(!quote.side)continue
        const side=quote.side.toUpperCase(),mid=quote.mid
        const key=forecastKey(series,minute,side,mid)
        if(!key) throw Error('Invalid forecast key')
        rows.push({key,open,settled,day:Math.floor((open-start)/day),series,ticker,y,side,mid,minute})
      }
    })
    fingerprints.push(history.fingerprint)
  }
  const all=[],folds=[]
  for(let d=21;d<56;d+=7) {
    const cutoff=start+d*day
    const {eligible,scores}=scoreFold(rows,cutoff)
    folds.push({from:date(cutoff),eligible,...summary(scores)})
    for(const s of scores)all.push(s)
  }
  const by=key=>Object.fromEntries(Object.entries(Object.groupBy(all,r=>r[key])).map(([k,v])=>[k,summary(v)]))
  return {schema:1,status:'RESEARCH ONLY',promotionAllowed:false,from:date(start),through:date(end-day),
    available:new Date(latest*1000).toISOString(),fingerprints,contracts:tickers.size,quoted,eligible:rows.length,
    holdout:{...summary(all),eligible:sum(folds,f=>f.eligible),...intervals(all),
      bySeries:by('series'),byMinute:by('minute'),folds},
    cells:fitCells(rows,Infinity)}
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [folder,mode,...extra]=process.argv.slice(2)
  if(!folder || (mode && mode!=='--write') || extra.length) throw Error('Use CACHE_DIR [--write]')
  const json=JSON.stringify(await build(folder))+'\n'
  if(Buffer.byteLength(json)>=80000) throw Error('Snapshot exceeds size budget')
  if(mode) await writeFile(new URL('../src/quarterForecast.json',import.meta.url),json)
  else process.stdout.write(json)
}
