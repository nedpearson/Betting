// Offline only. Node 24: node scripts/quarter-clusters.mjs 2026-12-20 data/quarters
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {featuredSeries} from '../api/_terminal.ts'
import {label, atMinute} from './quarter-history.mjs'
import {economics} from './quant-validation.mjs'

const day=86400, week=day*7
const date=t=>new Date(t*1000).toISOString().slice(0,10)
const check=(ok,why)=>{if(!ok) throw Error(why)}
const sum=(rows,f)=>rows.reduce((s,x)=>s+f(x),0)
const round=x=>Number(x.toFixed(8))
const rate=(n,d)=>d ? round(n/d) : null

// Correlate contemporaneous observations, never adjacent rows or unmatched legs.
function corr(pairs, f) {
  const n=pairs.length
  if(n<2 || [0,1].some(i=>pairs.every(p=>f(p[i])===f(pairs[0][i])))) return null
  const a=sum(pairs,p=>f(p[0]))/n, b=sum(pairs,p=>f(p[1]))/n
  const ab=sum(pairs,p=>(f(p[0])-a)*(f(p[1])-b))
  return rate(ab,Math.sqrt(sum(pairs,p=>(f(p[0])-a)**2)*sum(pairs,p=>(f(p[1])-b)**2)))
}

function strategy(groups, field, one) {
  const trades=[], daily=new Map(), picks=Object.fromEntries(featuredSeries.map(s=>[s,0]))
  let worst=null, losingWindows=0
  for (const rows of groups) {
    // Groups are already spread-ranked by decision-time prices, never delayed data.
    const selected=one ? rows.slice(0,1) : rows
    const net=sum(selected,r=>r[field].net), d=date(rows[0].open)
    if(round(net)<0) losingWindows++
    daily.set(d,(daily.get(d)??0)+net)
    worst=worst===null ? net : Math.min(net,worst)
    for (const r of selected) {trades.push(r[field]); picks[r.series]++}
  }
  const account=economics(trades)
  const days=[...daily].map(([utc,net])=>({utc,net:round(net)})).sort((a,b)=>a.net-b.net)
  return {picks,trades:account.trades,winRate:account.winRate,net:account.netUsd,cost:account.costUsd,
    netPerContract:rate(account.netUsd,account.trades),roi:account.returnOnCost,drawdown:account.drawdownUsd,
    costAtLeastPayout:trades.filter(t=>t.cost>=1-1e-9).length,unprofitableWins:trades.filter(t=>t.win && t.net<=0).length,
    profitableTrades:trades.filter(t=>t.net>0).length,losingWindows,
    worstWindow:worst===null ? null : round(worst),days:days.length,losingDays:days.filter(d=>d.net<0).length,
    worstDay:days[0]??null,bestDay:days.at(-1)??null}
}

function compare(groups) {
  const both=groups.filter(g=>g.every(r=>r.delayed))
  const losses=[0,0,0,0,0]
  for (const rows of groups) losses[rows.filter(r=>!r.trade.win).length]++
  const independent=groups.length ? featuredSeries.reduce((p,s)=>
    p*groups.filter(g=>!g.find(r=>r.series===s).trade.win).length/groups.length,1) : null
  return {windows:groups.length,windowsByNumberOfLosses:losses,allLoseRate:rate(losses[4],groups.length),
    independentAllLoseRate:independent===null?null:round(independent),
    all:strategy(groups,'trade',false),one:strategy(groups,'trade',true),
    delayMatched:{windows:both.length,allOriginal:strategy(both,'trade',false),allDelayed:strategy(both,'delayed',false),
      oneOriginal:strategy(both,'trade',true),oneDelayed:strategy(both,'delayed',true)}}
}

export function clusters(rows) {
  const windows=new Map()
  for(const r of rows) {
    const group=windows.get(r.open)??new Map()
    check(featuredSeries.includes(r.series) && !group.has(r.series) && r.open%900===0 &&
      r.close===r.open+900 && Date.parse(r.asOf)/1000===r.close-300,'Duplicate or mismatched T-5 contract')
    group.set(r.series,r)
    windows.set(r.open,group)
  }
  const quotes=[...windows.values()], pairs={}
  for(const [i,a] of featuredSeries.entries()) for(const b of featuredSeries.slice(i+1)) {
    const aligned=quotes.filter(g=>g.has(a)&&g.has(b)).map(g=>[g.get(a),g.get(b)])
    const active=aligned.filter(([x,y])=>x.trade && y.trade)
    pairs[a+'/'+b]={quoted:aligned.length,direction:corr(aligned,r=>r.outcome),favorites:active.length,
      correct:corr(active,r=>r.trade.win),net:corr(active,r=>r.trade.net)}
  }
  const spread=r=>Math.round((r.yesAsk-r.yesBid)*10000)
  const groups=quotes.map(g=>featuredSeries.map(s=>g.get(s)).filter(r=>r?.trade)
    .sort((a,b)=>spread(a)-spread(b)))
  const complete=groups.filter(g=>g.length===featuredSeries.length)
  const all=economics(rows.flatMap(r=>r.trade?[r.trade]:[]))
  return {quotedWindows:quotes.length,allEligibleTrades:all.trades,allEligibleNet:all.netUsd,pairs,
    fourWay:compare(complete)}
}

// Independently join each offline receipt to the exact set of requested contracts.
// Missing books and missing windows stay out of the matched comparison.
async function receipt(folder,name,path) {
  const r=JSON.parse(await readFile(join(folder,name+'.json'),'utf8'))
  check(r.url==='https://external-api.kalshi.com/trade-api/v2/'+path && Number.isFinite(Date.parse(r.receivedAt))
    && !r.data.cursor && Array.isArray(r.data.markets),'Invalid offline receipt')
  return r
}

export async function audit(through,dir) {
  const end=Date.parse(through+'T00:00:00Z')/1000+day, start=end-4*week
  check(Number.isFinite(end)&&date(end-day)===through && end+3600<=Date.now()/1000,'Expected completed UTC day')
  const seen=new Set(), listed=new Set(), rows=[]
  let finalized=0
  for(let from=start;from<end;from+=week) {
    const folder=join(dir,date(from)), entries=[]
    for(const series of featuredSeries) {
      const r=await receipt(folder,'listings-'+series,'markets?series_ticker='+series+
        '&status=settled&limit=1000&min_settled_ts='+from+'&max_settled_ts='+(from+week+3600))
      for(const m of r.data.markets) {
        const open=Date.parse(m.open_time)/1000
        if(!(open>=from && open<from+week)) continue
        const key=series+'/'+open
        check(!seen.has(m.ticker) && !listed.has(key),'Duplicate listing')
        seen.add(m.ticker)
        listed.add(key)
        entries.push({open,ticker:m.ticker,contract:label(m,series,Date.parse(r.receivedAt)/1000)})
      }
    }
    for(let t=from;t<from+week;t+=10800) {
      const group=entries.filter(r=>t<=r.open && r.open<t+10800).sort((a,b)=>
        featuredSeries.indexOf(a.ticker.split('-')[0])-featuredSeries.indexOf(b.ticker.split('-')[0])||a.open-b.open)
      if(!group.length) continue
      const ids=new Set(group.map(r=>r.ticker))
      const page=await receipt(folder,'candles-'+t,'markets/candlesticks?market_tickers='+[...ids].join(',')+
        '&start_ts='+t+'&end_ts='+(t+10800)+'&period_interval=1')
      const books=new Map()
      for(const {market_ticker:id,candlesticks} of page.data.markets) {
        check(ids.has(id)&&!books.has(id)&&Array.isArray(candlesticks),'Unmatched or duplicate candle series')
        books.set(id,candlesticks)
      }
      for(const {contract} of group) if(contract) {
        finalized++
        const row=atMinute(contract,books.get(contract.ticker),5)
        if(row) rows.push(row)
      }
    }
  }
  return {from:date(start),through,expectedWindows:28*96,listed:listed.size,finalized,quotes:rows.length,
    ...clusters(rows),finalWeek:clusters(rows.filter(r=>r.open>=end-week)).fourWay,
    notes:['Retrospective paper only. Every eligible majority bid exceeds 50 cents and spread is at most 3 cents.',
      'Pairs use exact shared windows. Direction is binary YES settlement, correct indicates favorite won, net is simulated USD.',
      'Four-way comparison requires all four favorites. One selects minimum T-5 spread, ties BTC, ETH, SOL, XRP. No depth or fill evidence.',
      'One contract per selected asset at the candle ask plus rounded quadratic fee and $0.005 slippage. Delay keeps side and asset fixed and reprices at T-4.',
      'Win rate counts correct directions. Cost at least payout means the assumed fee and slippage consume all remaining upside even on a correct call.',
      'Daily stresses use UTC entry day. Drawdown uses observed settlement order. Product of marginal loss frequencies is a descriptive independence reference.']}
}

// Only these aggregates are bundled into the owner dashboard.
export function riskSummary({from,through,fourWay}) {
  const {windows,windowsByNumberOfLosses,independentAllLoseRate,all} = fourWay
  check(windows>0 && all.trades===4*windows && Number.isFinite(independentAllLoseRate),'Missing matched windows')
  return {from,through,windows,allLost:windowsByNumberOfLosses[4],independentAllLoseRate,
    trades:all.trades,unprofitableWins:all.unprofitableWins}
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [through,dir,option]=process.argv.slice(2)
  check(through && dir && (!option || option==='--summary'),'Usage: node scripts/quarter-clusters.mjs YYYY-MM-DD CACHE_DIR [--summary]')
  const report=await audit(through,dir)
  console.log(JSON.stringify(option ? riskSummary(report) : report,null,2))
}
