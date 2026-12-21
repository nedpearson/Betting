// Offline only. Node 24: node scripts/quarter-spot.mjs 2026-12-20 data/quarters
// Each invocation freezes one 21-day fit, then scores the following seven UTC days.
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { candles } from './coinbase-minute.mjs'
import { bookAt, replay } from './quarter-history.mjs'
import { economics, simulate } from './quant-validation.mjs'

const day=86400, assets=['BTC','ETH','SOL','XRP'], modes=['market','calibrated','spot']
const date=t=>new Date(1000*t).toISOString().slice(0,10)
const sum=(rows,f)=>rows.reduce((s,r,i)=>s+f(r,i),0)
const round=n=>Number(n.toFixed(9))
const map=(keys,f)=>Object.fromEntries(keys.map(k=>[k,f(k)]))
const check=(ok,msg)=>{if(!ok) throw Error(msg)}
const logit=p=>Math.log(p/(1-p))
const sigmoid=x=>1/(1+Math.exp(-x))

// Index by the end of the bar. A Coinbase candle is stamped at its start.
export function minuteIndex(bars) {
  const index=new Map()
  for(const [start,,,,close,volume] of bars) {
    check(Number.isInteger(start) && start%60===0 && !index.has(start+60),'Duplicate or misaligned minute')
    index.set(start+60,Number.isFinite(close) && close>0 && Number.isFinite(volume) && volume>0 ? close : null)
  }
  return index
}

export function spotFeature(index,open) {
  // Last close ends at T-6, one full minute before the T-5 decision.
  const end=open+9*60
  let previous, squares=0
  for(let t=end-3600;t<=end;t+=60) {
    const price=index.get(t)
    if(!price) return null
    if(previous) squares+=Math.log(price/previous)**2
    previous=price
  }
  if(!(squares>0 && Number.isFinite(squares))) return null
  // RMS of 60 close-to-close log returns. Five minutes plus one third
  // for a Brownian final-minute average. The spot move proxies index movement.
  const z=Math.log(previous/index.get(open))/Math.sqrt((squares/60)*(5+1/3))
  return Math.max(-5,Math.min(5,z))
}

// Solve a positive definite system with at most three columns.
function solve(H,g) {
  const a=H.map((row,i)=>[...row,g[i]])
  for(let i=0;i<a.length;i++) {
    const pivot=a[i][i]
    check(pivot>0,'Invalid curvature')
    a[i]=a[i].map(x=>x/pivot)
    for(let j=0;j<a.length;j++) if(i!==j) {
      const scale=a[j][i]
      a[j]=a[j].map((x,k)=>x-scale*a[i][k])
    }
  }
  return a.map(row=>row.at(-1))
}

// Offset logit(midpoint) + a + b*logit(midpoint) [+ c*z].
// Minimize SUM log loss + 5*(a²+b²+c²). No holdout parameter search.
export function fit(rows,withSpot) {
  check(rows.length>0,'No training observations')
  const data=rows.map(({book,z,outcome})=>{
    const m=logit(book.mid)
    return {m,x:withSpot?[1,m,z]:[1,m],y:outcome}
  })
  let beta=data[0].x.map(()=>0)
  const eta=({m,x},b)=>m+sum(x,(v,i)=>v*b[i])
  for(let iter=0;iter<50;iter++) {
    const g=beta.map(v=>10*v), H=beta.map((_,i)=>beta.map((_,j)=>i===j?10:0))
    for(const d of data) {
      const p=sigmoid(eta(d,beta))
      for(let j=0;j<beta.length;j++) {
        g[j]+=d.x[j]*(p-d.y)
        for(let k=0;k<beta.length;k++) H[j][k]+=d.x[j]*d.x[k]*p*(1-p)
      }
    }
    const step=solve(H,g)
    if(Math.max(...step.map(Math.abs))<1e-10) return beta
    beta=beta.map((v,i)=>v-step[i])
  }
  throw Error('Fit failed to converge')
}

export function predict(book,z,beta) {
  return sigmoid(beta[0]+(1+beta[1])*logit(book.mid)+(beta[2]??0)*z)
}

const price=(book,p,side,outcome,available)=>simulate({
  yesBid:book.yesBid,yesAsk:book.yesAsk,probs:{model:p},sides:{model:side},outcome,available
},'model')

// Only decision-time data enters selection. Outcome is irrelevant to expected value.
function opportunity(book,p) {
  if(!book || !Number.isFinite(p) || p<0 || p>1 || Math.round((book.yesAsk-book.yesBid)*10000)>300) return null
  const yes=price(book,p,'yes',0,null).expected, no=price(book,p,'no',0,null).expected
  const edge=Math.max(yes,no)
  return {edge,side:edge<0.03-1e-12?null:yes>no?'yes':'no'}
}

export function choose(book,p) {
  return opportunity(book,p)?.side??null
}

function evaluate(r,models) {
  const {book,z,later,outcome,available}=r
  const scores=map(modes,k=>{
    const p=k==='market'?book.mid:predict(book,z,models[k])
    const {side,edge}=opportunity(book,p)??{}
    return {edge,brier:(p-outcome)**2,logLoss:-Math.log(Math.max(1e-12,outcome?p:1-p)),
      trade:side ? price(book,p,side,outcome,available) : null,
      delayed:side && later ? price(later,p,side,outcome,available) : null}
  })
  return {asset:r.asset,date:date(r.open),scores}
}

function summarize(rows) {
  const n=rows.length
  const mean=f=>n?round(sum(rows,f)/n):null
  return {n,...map(modes,k=>{
    const trades=rows.flatMap(r=>r.scores[k].trade??[])
    const e=economics(trades), delayed=economics(rows.flatMap(r=>r.scores[k].delayed??[]))
    const yes=trades.filter(t=>t.side==='yes').length
    const days=Object.values(Object.groupBy(rows,r=>r.date))
    const best=Math.max(...days.map(day=>sum(day,r=>r.scores[k].trade?.net??0)))
    const edges=rows.map(r=>r.scores[k].edge).filter(Number.isFinite)
    function leaveOneDayOut(loss) {
      if(days.length<2) return null
      const delta=r=>r.scores[k][loss]-r.scores.market[loss]
      const total=sum(rows,delta)
      const values=days.map(d=>(total-sum(d,delta))/(n-d.length))
      return [round(Math.min(...values)),round(Math.max(...values))]
    }
    return {brier:mean(r=>r.scores[k].brier),logLoss:mean(r=>r.scores[k].logLoss),
      brierDelta:mean(r=>r.scores[k].brier-r.scores.market.brier),
      logLossDelta:mean(r=>r.scores[k].logLoss-r.scores.market.logLoss),
      omitDayDelta:{brier:leaveOneDayOut('brier'),logLoss:leaveOneDayOut('logLoss')},
      eligibleBooks:edges.length, positiveEdges:edges.filter(x=>x>1e-12).length,
      maxEdge:edges.length?round(Math.max(...edges)):null,
      trades:e.trades, wins:sum(trades,t=>t.win), yes, no:trades.length-yes,
      net:e.netUsd, cost:e.costUsd, fees:e.feesUsd, drawdown:e.drawdownUsd, roi:e.returnOnCost,
      withoutBestDay:e.trades?round(e.netUsd-best):null,
      delayed:{trades:delayed.trades,net:delayed.netUsd,missing:e.trades-delayed.trades}}
  })}
}

export function study(rows,split) {
  const train=[],test=[]
  const counts=n=>({expected:n*96*assets.length,finalized:0,missingBook:0,missingSpot:0,lateLabel:0,matched:0})
  const coverage={train:counts(21),test:counts(7)}
  for(const r of rows) {
    check(r.open>=split-21*day && r.open<split+7*day,'Contract outside study')
    const earlier=r.open<split, tally=earlier?coverage.train:coverage.test
    tally.finalized++
    if(!r.book) {tally.missingBook++; continue}
    if(!Number.isFinite(r.z)) {tally.missingSpot++; continue}
    if(earlier && !(Date.parse(r.available)<split*1000)) {tally.lateLabel++; continue}
    tally.matched++
    if(earlier) train.push(r)
    else test.push(r)
  }
  const models={calibrated:fit(train,false),spot:fit(train,true)}
  const scored=test.map(r=>evaluate(r,models))
  const dates=Array.from({length:7},(_,i)=>date(split+i*day))
  return {split:date(split),coverage,fit:map(Object.keys(models),k=>models[k].map(round)),
    all:summarize(scored),byAsset:map(assets,k=>summarize(scored.filter(r=>r.asset===k))),
    byDay:map(dates,d=>summarize(scored.filter(r=>r.date===d)))}
}

export async function run(through,folder) {
  const end=Date.parse(through+'T00:00:00Z')/1000+day, from=date(end-28*day)
  const bars=await candles(from,date(end),true)
  const index=map(assets,k=>minuteIndex(bars[k]))
  const rows=[]
  const archive=await replay(through,folder,true,(contract,quotes)=>{
    const asset=contract.series.slice(2,-3), at=contract.close-300
    check(assets.includes(asset),'Unexpected asset')
    rows.push({...contract,asset,book:bookAt(quotes,at),later:bookAt(quotes,at+60),
      z:spotFeature(index[asset],contract.open)})
  })
  return {schema:1,status:'RESEARCH ONLY',promotionAllowed:false,from,through,
    fingerprints:{kalshi:archive.fingerprint,coinbase:createHash('sha256').update(JSON.stringify(bars)).digest('hex')},
    minutes:map(assets,k=>bars[k].length),archive:archive.coverage,...study(rows,end-7*day),
    notes:[
      'Pooled 21-day estimate, unchanged for seven UTC test dates. Only labels settled strictly before the split enter training. Dates previously inspected are exploratory.',
      'Spot closes ending at open and T-6 proxy CF Benchmarks movement. No interpolation. Require 61 consecutive positive-volume closes. Fit coefficients [a,b,c] adjust midpoint log odds by a + b*logit(mid) + c*z.',
      'Score all matched T-5 quotes. Loss deltas subtract midpoint. Buy one side only for spread at most 3 cents and modeled edge at least 3 cents after rounded quadratic fee and 0.5 cent slippage.',
      'Omit-day deltas are sensitivity ranges from dropping each test date in turn without refitting. They are not confidence intervals.',
      'Max edge is the largest modeled dollar margin after costs among eligible books. Positive edges below threshold do not trade. Delay reprices the frozen side at T-4. Without-best-day net removes one UTC decision date jointly across assets in the pooled result. No depth, real fills or publication timestamps verified.'
    ]}
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  if (process.argv[2]==='--summary') {
    const dir=process.argv[3], dates=process.argv.slice(4)
    check(dir && dates.length===2 && Date.parse(dates[1])-Date.parse(dates[0])===28*day*1000,
      'Use --summary CACHE_DIR EARLY_END LATE_END for consecutive 28-day samples')
    const summaries=[]
    for(const date of dates) {
      const {split,through,all}=await run(date,dir)
      const {eligibleBooks,positiveEdges,maxEdge,trades}=all.spot
      check(eligibleBooks>0 && maxEdge!==null,'No eligible quotes')
      summaries.push({split,through,matched:all.n,eligibleBooks,positiveEdges,maxEdge,trades,
        market:all.market.brier,calibrated:all.calibrated.brier,spot:all.spot.brier,
        omitDay:all.spot.omitDayDelta.brier})
    }
    console.log(JSON.stringify(summaries,null,2))
  } else {
    const [through,dir,...extra]=process.argv.slice(2)
    check(through && dir && !extra.length,'Use YYYY-MM-DD CACHE_DIR')
    console.log(JSON.stringify(await run(through,dir),null,2))
  }
}
