// Public, retrospective replay. No private input, scheduling, forecast fitting or order calls.
// Node 24: node scripts/quarter-history.mjs 2026-12-20 data/quarters > src/quarterHistory.json
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as wait } from 'node:timers/promises'
import { featuredSeries } from '../api/_terminal.ts'
import { digest } from '../api/_weatherLadder.mjs'
import { economics, metrics, simulate } from './quant-validation.mjs'

const indices = {KXBTC15M:'BRTI', KXETH15M:'ETHUSDRTI', KXSOL15M:'SOLUSDRTI', KXXRP15M:'XRPUSDRTI'}
const day = 86400, week = day*7
const base = 'https://external-api.kalshi.com/trade-api/v2/'
const iso = t => new Date(t*1000).toISOString()
const utc = t => iso(t).slice(0,10)
const stamp = t => typeof t==='string' && /T.*(Z|[+-]\d\d:\d\d)$/.test(t) ? Date.parse(t)/1000 : NaN
const ensure = (ok,message) => { if (!ok) throw Error(message) }
const round = n => Number(n.toFixed(8))
const ticks = x => typeof x==='string' && /^0\.\d{1,4}$/.test(x) ? Math.round(Number(x)*10000) : NaN

export function bookAt(candles, at) {
  const match = candles?.filter(c=>c?.end_period_ts===at)
  if (match?.length !== 1) return null
  const bid = ticks(match[0].yes_bid?.close_dollars), ask = ticks(match[0].yes_ask?.close_dollars)
  if (!(bid>0 && bid<ask && ask<10000)) return null
  const side = ask-bid>300 ? null : bid>5000 ? 'yes' : ask<5000 ? 'no' : null
  const sum = bid+ask
  return {yesBid:bid/10000,yesAsk:ask/10000,mid:sum/20000,side,
    band:Math.floor((side==='no' ? 20000-sum : sum)/2000)}
}

function supportedRule(m,series) {
  const index=indices[series],rule=m.rules_primary
  if (!index || typeof rule!=='string' || !rule.endsWith(', then the market resolves to Yes.')) return false
  const prefix="If the simple average of the sixty seconds of CF Benchmarks' "
  // Some contracts specify the actual numeric threshold and an underscore in the index name.
  const literal=/ is at least (\d+(?:\.\d+)?), then the market resolves to Yes\.$/.exec(rule)
  if(literal) return Number(literal[1])===m.floor_strike &&
    [index,index.replace('USDRTI','USD_RTI')].some(id=>rule.startsWith(prefix+id+' before '))
  return rule.startsWith(prefix+index+' before ') &&
    rule.includes(" is at least the simple average of the sixty seconds of CF Benchmarks' "+index+" before ")
}

export function label(m,series,now) {
  const open = stamp(m.open_time), close = stamp(m.close_time), settled = stamp(m.settlement_ts)
  const y = m.result==='yes' ? 1 : m.result==='no' ? 0 : null
  if (!featuredSeries.includes(series) || m.market_type !== 'binary' || m.status!=='finalized' ||
      m.series_ticker != null && m.series_ticker !== series || !m.event_ticker?.startsWith(series+'-') ||
      !m.ticker?.startsWith(m.event_ticker+'-') || !/^[A-Z0-9-]+$/.test(m.ticker) ||
      m.strike_type!=='greater_or_equal' || !(Number.isFinite(m.floor_strike) && m.floor_strike>0) ||
      !supportedRule(m,series) ||
      !(close-open===900 && open%900===0 && settled>=close && settled<=now) ||
      y===null || m.settlement_value_dollars!==y+'.0000' || typeof m.expiration_value!=='string' ||
      !/^\d+(\.\d+)?$/.test(m.expiration_value) || !(Number(m.expiration_value)>0 && Number.isFinite(Number(m.expiration_value))) ||
      Number(Number(m.expiration_value)>=m.floor_strike)!==y) return null
  return {series,open,close,available:iso(settled),ticker:m.ticker,outcome:y}
}

export function atMinute(contract, candles, minutes) {
  ensure(Number.isInteger(minutes) && minutes>0 && minutes<15, 'Invalid decision time')
  const at = contract.close - minutes*60
  const quote = bookAt(candles,at)
  if (!quote) return null
  // Select the side once. A one-minute delay changes only the ask paid.
  const {side,mid,band,yesAsk,yesBid} = quote
  const later = minutes>1 ? bookAt(candles,at+60) : null
  const row = {...contract,asOf:iso(at),yesAsk,yesBid,band,probs:{market:mid,favorite:mid},sides:{favorite:side}}
  return {...row, trade:simulate(row,'favorite'), delayed:later ?
    simulate({...row,yesBid:later.yesBid,yesAsk:later.yesAsk},'favorite') : null}
}

// Freeze the first 21 days before testing the final week. Estimate each
// group's YES calibration error, preserving the current price inside a band.
// For a sensitivity check, require the 3-cent gap to survive two standard
// errors clustered by UTC day. Neither screen constitutes model approval.
export function gapTest(rows, split) {
  const groups=new Map(), entries=[], cautious=[]
  const key=r=>[r.series,r.sides.favorite,r.band].join('/')
  for (const r of rows) {
    if (!(r.open<split && stamp(r.available)<split) || !r.sides.favorite) continue
    const id=key(r), date=utc(r.open)
    if(!groups.has(id)) groups.set(id,new Map())
    const daily=groups.get(id), b=daily.get(date)??{n:0,error:0}
    b.n++; b.error+=r.outcome-r.probs.market
    daily.set(date,b)
  }
  const estimates=new Map()
  for(const [id,days] of groups) {
    const values=[...days.values()], n=values.reduce((a,b)=>a+b.n,0)
    if(n<30 || days.size<10)continue
    const bias=values.reduce((a,b)=>a+b.error,0)/n
    const ss=values.reduce((a,b)=>a+(b.error-bias*b.n)**2,0)
    estimates.set(id,{bias,se:Math.sqrt(ss*days.size/(days.size-1))/n})
  }
  let priced=0, matched=0
  for(const r of rows) {
    if(r.open<split || !r.sides.favorite)continue
    priced++
    const group=estimates.get(key(r))
    if(!group)continue
    matched++
    const yes=Math.min(1,Math.max(0,r.probs.market+group.bias))
    for(const side of ['yes','no']) {
      const t=simulate({...r,probs:{adjusted:yes},sides:{adjusted:side}},'adjusted')
      if(t.expected<0.03-1e-8)continue
      entries.push(t)
      if(t.expected-2*group.se>=0.03-1e-8)cautious.push(t)
    }
  }
  const report=trades=>({trades:trades.length,yes:trades.filter(t=>t.side==='yes').length,
    wins:trades.filter(t=>t.win).length,net:trades.length?economics(trades).netUsd:null,
    outlay:trades.length?economics(trades).costUsd:null})
  return {split:utc(split),priced,matched,point:report(entries),buffered:report(cautious)}
}

function summarize(rows) {
  if (!rows.length) return null
  const trades=rows.flatMap(r=>r.trade?[r.trade]:[])
  const {brier, logLoss, calibrationError, paper, exploratory95}=metrics(rows,'favorite',false)
  const delayed=economics(rows.flatMap(r=>r.delayed?[r.delayed]:[]))
  return {quotes:rows.length,brier,logLoss,calibrationError,wins:trades.filter(t=>t.win).length,
    trades:trades.length,net:paper.netUsd,cost:paper.costUsd,drawdown:paper.drawdownUsd,fees:paper.feesUsd,
    beforeCosts:trades.length ? round(paper.netBeforeSlippageUsd+paper.feesUsd) : null,
    netPerQuotedEvent95:exploratory95?.paperNetUsdPerEvent??null,
    delayed:{trades:delayed.trades,net:delayed.netUsd}}
}

// Ordered weeks, fixed series and exact URLs. No credentials or arbitrary hosts.
// Raw exchange responses stay in the local cache. Only aggregate statistics ship.
async function page(dir,name,path,offline) {
  const file=join(dir,name+'.json'),url=base+path
  try {
    const cached=JSON.parse(await readFile(file,'utf8'))
    ensure(cached.url===url && Number.isFinite(stamp(cached.receivedAt)), 'Mismatched cache receipt')
    return cached.data
  } catch (e) { if (e.code!=='ENOENT' || offline) throw e }
  for (let attempt=0;attempt<4;attempt++) {
    await wait(500)
    const response=await fetch(url,{credentials:'omit',redirect:'error',cache:'no-store',
      signal:AbortSignal.timeout(18000)}).catch(()=>null)
    if (response?.ok) {
      const data=await response.json()
      await writeFile(file,JSON.stringify({url,receivedAt:new Date().toISOString(),data}),{flag:'wx'})
      return data
    }
    if (response && response.status!==429 && response.status<500) break
    await wait(Math.max(2000*2**attempt,Number(response?.headers.get('retry-after'))*1000||0))
  }
  throw Error('Public history unavailable for '+name)
}

export async function replay(through,folder,offline=false,onContract) {
  const end=Date.parse(through+'T00:00:00Z')/1000+day, start=end-4*week
  const now=Date.now()/1000
  ensure(end+3600<=now && utc(end-day)===through, 'Expected a finished UTC date with settlement grace')
  const seen=new Set(), byMinute={10:[],5:[],2:[]}, buckets={}, hashes=[]
  const coverage={expected:4*7*96*featuredSeries.length,listed:0,finalized:0,rejected:0}
  for (let from=start;from<end;from+=week) {
    const dir=join(folder,utc(from))
    if (!offline) await mkdir(dir,{recursive:true})
    const all=[]
    for (const series of featuredSeries) {
      const source=await page(dir,'listings-'+series,'markets?series_ticker='+series+
        '&status=settled&limit=1000&min_settled_ts='+from+'&max_settled_ts='+(from+week+3600),offline)
      ensure(source.cursor==='' && Array.isArray(source.markets),'Missing listing or additional pages')
      const markets=source.markets.filter(m=>stamp(m.open_time)>=from && stamp(m.close_time)<=from+week)
        .sort((a,b)=>stamp(a.open_time)-stamp(b.open_time))
      for (const m of markets) {
        const key=series+'/'+stamp(m.open_time)
        ensure(!seen.has(key) && !seen.has(m.ticker) && m.ticker?.startsWith(series+'-') &&
          /^[A-Z0-9-]{1,80}$/.test(m.ticker),'Ambiguous market')
        seen.add(key); seen.add(m.ticker)
        all.push({m,series})
      }
    }
    coverage.listed+=all.length
    // Limit each batch to 48 tickers and three hours.
    for(let t=from;t<from+week;t+=10800) {
      const group=all.filter(({m})=>stamp(m.open_time)>=t && stamp(m.open_time)<t+10800)
      if(!group.length)continue
      const requested=new Set(group.map(({m})=>m.ticker))
      const source=await page(dir,'candles-'+t,'markets/candlesticks?market_tickers='+[...requested].join(',')+
        '&start_ts='+t+'&end_ts='+(t+10800)+'&period_interval=1',offline)
      ensure(!source.cursor && Array.isArray(source.markets),'Incomplete candles')
      const index=new Map()
      for(const item of source.markets) {
        ensure(!index.has(item.market_ticker) && requested.has(item.market_ticker) &&
          Array.isArray(item.candlesticks),'Bad candle identity')
        index.set(item.market_ticker,item.candlesticks)
      }
      for(const {m,series} of group) {
        const result=label(m,series,now)
        if (!result) {coverage.rejected++; continue}
        coverage.finalized++
        const bars=index.get(m.ticker)
        const quotes=[]
        for(let i=1;i<=14;i++) {
          const row=atMinute(result,bars,i)
          quotes.push(row ? [row.yesBid,row.yesAsk] : null)
          if(!row)continue
          byMinute[i]?.push(row)
          if(!row.trade)continue
          const k=[series,i,row.trade.side,row.band].join('/')
          const b=buckets[k]??={n:0,wins:0,days:new Set(),net:0}
          b.n++;b.wins+=row.trade.win;b.days.add(utc(result.open));b.net+=row.trade.net
        }
        hashes.push(digest([result,m.floor_strike,m.expiration_value,m.rules_primary,m.rules_secondary,quotes]))
        onContract?.(result,bars)
      }
    }
  }
  ensure(coverage.listed===coverage.finalized+coverage.rejected && coverage.listed<=coverage.expected &&
    coverage.finalized>0,'Invalid archive coverage')
  const summary=Object.fromEntries(Object.entries(byMinute).map(([i,rows])=>[i,{
    all:summarize(rows),...Object.fromEntries(featuredSeries.map(s=>[s,summarize(rows.filter(r=>r.series===s))]))
  }]))
  return {schema:1,from:utc(start),through,coverage,fingerprint:digest(hashes),summary,
    gaps:Object.fromEntries(Object.entries(byMinute).map(([i,rows])=>[i,gapTest(rows,end-week)])),
    buckets:Object.fromEntries(Object.entries(buckets).sort().map(([k,v])=>[k,[v.n,v.wins,v.days.size,round(v.net)]]))}
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const [through,dir,option]=process.argv.slice(2)
  ensure(through && dir && (!option || option==='--offline'),'Use YYYY-MM-DD CACHE_DIR [--offline]')
  console.log(JSON.stringify(await replay(through,dir,option==='--offline')))
}
