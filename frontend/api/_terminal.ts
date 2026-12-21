// Public, read-only research; no provider keys or account routes.
const BASE='https://external-api.kalshi.com/trade-api/v2';
const STATIONS=Object.freeze({
  nyc:{name:'New York',station:'KNYC',series:'KXHIGHNY',grid:'OKX/34,45'},
  chi:{name:'Chicago',station:'KMDW',series:'KXHIGHCHI',grid:'LOT/72,69'},
  mia:{name:'Miami',station:'KMIA',series:'KXHIGHMIA',grid:'MFL/105,51'},
  lax:{name:'Los Angeles',station:'KLAX',series:'KXHIGHLAX',grid:'LOX/149,41'}
});
const finite=(n:unknown):n is number=>typeof n==='number'&&Number.isFinite(n);
const str=(x:unknown)=>typeof x==='string'?x:null;
const stamp=(x:unknown)=>typeof x==='string'&&/(Z|[+-]\d\d:\d\d)$/.test(x)&&Number.isFinite(Date.parse(x))?x:null;
export function price(x:unknown):string|null {
  if(typeof x!=='string'||!/^\d+(\.\d+)?$/.test(x)||!Number.isFinite(Number(x))||Number(x)>1)return null;
  return x;
}
function size(x:unknown){return typeof x==='string'&&/^\d+(\.\d+)?$/.test(x)&&Number.isFinite(Number(x))?x:null}
function ticket(x:unknown):x is string{return typeof x==='string'&&/^[A-Z0-9_.-]{1,128}$/.test(x)}
export function normalizeContract(m:any,event?:string){
  if(!ticket(m?.ticker)||!ticket(m.event_ticker)||(event&&m.event_ticker!==event))return null;
  const bid=price(m.yes_bid_dollars),ask=price(m.yes_ask_dollars);
  return {ticker:m.ticker,event_ticker:m.event_ticker,title:str(m.title)||m.ticker,yes_sub_title:str(m.yes_sub_title),status:str(m.status),close_time:stamp(m.close_time),
    yes_bid:bid,yes_ask:ask,no_bid:price(m.no_bid_dollars),no_ask:price(m.no_ask_dollars),
    yes_bid_size:size(m.yes_bid_size_fp),yes_ask_size:size(m.yes_ask_size_fp),last_price:price(m.last_price_dollars),
    spread:bid!==null&&ask!==null&&Number(ask)>=Number(bid)?(Number(ask)-Number(bid)).toFixed(4):null,
    volume:size(m.volume_fp),open_interest:size(m.open_interest_fp),rules_primary:str(m.rules_primary),rules_secondary:str(m.rules_secondary),
    source_quote_time:null,metadata_updated:stamp(m.updated_time),strike_type:str(m.strike_type),floor_strike:finite(m.floor_strike)?m.floor_strike:null,cap_strike:finite(m.cap_strike)?m.cap_strike:null};
}
export function normalizeEvents(d:any){
  if(!Array.isArray(d?.events)||typeof d.cursor!=='string')throw Error('Invalid event response');
  const seen=new Set<string>();const events=[];
  for(const e of d.events){
    if(!ticket(e?.event_ticker)||!ticket(e.series_ticker)||seen.has(e.event_ticker))continue;
    seen.add(e.event_ticker);events.push({event_ticker:e.event_ticker,series_ticker:e.series_ticker,title:str(e.title)||e.event_ticker,category:str(e.category)||'Unclassified',updated:stamp(e.last_updated_ts)});
  }
  return {events,cursor:d.cursor};
}
async function get(url:string,timeout=7000){
  const r=await fetch(url,{headers:{Accept:'application/json','User-Agent':'BridgeBox public research terminal'},cache:'no-store',redirect:'error',signal:AbortSignal.timeout(timeout)});
  if(!r.ok)throw Error('Upstream HTTP '+r.status);
  return r.json();
}
async function discussionFor(office:string){
 const listing=await get('https://api.weather.gov/products/types/AFD/locations/'+office);
 const entries=Array.isArray(listing?.['@graph'])?listing['@graph']:[];
 const id=entries[0]?.id;
 if(typeof id!=='string'||! /^[a-f0-9-]{36}$/i.test(id))throw Error('Discussion missing');
 const p=await get('https://api.weather.gov/products/'+id);
 const issued=stamp(p?.issuanceTime);
 if(!issued||Date.parse(issued)>Date.now()||typeof p.productText!=='string'||!p.productText.trim())throw Error('Invalid discussion');
 return {office,id,issued,text:p.productText.slice(0,20000),source:'NWS Area Forecast Discussion'};
}
const cache=new Map<string,{at:number,data:any}>();
const pending=new Map<string,Promise<any>>();
async function cached(key:string,ttl:number,fn:()=>Promise<any>){
  const old=cache.get(key), now=Date.now();if(old&&now>=old.at&&now-old.at<ttl)return old.data;
  const inflight=pending.get(key);if(inflight)return inflight;
  const p=fn().then(data=>{
    if(data==null)return data; // A rollover gap must not hide the new contract for the entire cache TTL.
    if(cache.size>=60)cache.delete(cache.keys().next().value!);
    cache.set(key,{at:Date.now(),data});
    return data;
  }).finally(()=>pending.delete(key));
  pending.set(key,p);return p;
}
export function stationObservation(p:any,now:number){
  const time=stamp(p?.timestamp),t=p?.temperature;
  if(!time||Date.parse(time)>now||t?.unitCode!=='wmoUnit:degC'||!finite(t.value)||!['V','S'].includes(t.qualityControl))return null;
  return {time,temperature_f:t.value*9/5+32,original_c:t.value,quality:t.qualityControl};
}
export function hourlyPeriods(d:any,now:number){
  const ps=d?.properties?.periods;
  if(!Array.isArray(ps))return [];
  return ps.filter((p:any)=>stamp(p.startTime)&&stamp(p.endTime)&&Date.parse(p.endTime)>now&&Date.parse(p.startTime)<now+12*3600000&&p.temperatureUnit==='F'&&finite(p.temperature)).slice(0,12).map((p:any)=>({time:p.startTime,temperature_f:p.temperature,summary:str(p.shortForecast)}));
}
export function shortSeries(data:any) {
  if (!Array.isArray(data?.series) || data.cursor) throw Error('Incomplete series list')
  const entries = new Map<string,string>()
  for(const row of data.series) {
    if (!ticket(row?.ticker) || /15MTEST$/.test(row.ticker)) continue
    if (/15M$/.test(row.ticker) || /\b15[ -]?min(?:ute)?s?\b/i.test(row.title) ||
        /^(15m|fifteen_min(?:ute)?s?|15_min(?:ute)?s?)$/i.test(row.frequency)) {
      entries.set(row.ticker, str(row.title) || row.ticker)
    }
  }
  return [...entries].sort(([a],[b])=>a.localeCompare(b))
}

export function currentWindow(data:any, series:string, now:number) {
  if (!ticket(series) || data?.cursor!=='' || !Array.isArray(data.markets))
    throw Error('Incomplete markets')
  const eligible = []
  for (const m of data.markets) {
    const contract = normalizeContract(m)
    const open = stamp(m?.open_time)
    if (!contract || !contract.event_ticker.startsWith(series+'-') ||
        (m.series_ticker != null && m.series_ticker!==series) ||
        !contract.ticker.startsWith(contract.event_ticker+'-') || !open || !contract.close_time)
      throw Error('Invalid market identity')
    if (m.status !== 'active' || m.result || m.settlement_ts) continue
    const start=Date.parse(open), end=Date.parse(contract.close_time)
    if (start<=now && now<end && end-start===900000)
      eligible.push({...contract,open_time:open,close_time:contract.close_time})
  }
  if (eligible.length!==1) return null
  const market=eligible[0]
  if (market.floor_strike===null || !market.rules_primary?.trim()) return null
  return market
}

export const featuredSeries = Object.freeze(['KXBTC15M', 'KXETH15M', 'KXSOL15M', 'KXXRP15M'])

// Kalshi supplies bids on the two outcomes. A YES ask consumes NO bids, and vice versa.
// Keep prices in integer ten-thousandths until formatting, including sub-cent ticks.
function topBid(levels: unknown) {
  if (!Array.isArray(levels) || levels.length !== 1 || !Array.isArray(levels[0]) || levels[0].length !== 2)
    throw Error('Missing depth')
  const bid = price(levels[0][0]), quantity = size(levels[0][1])
  if (!bid || !/^0\.\d{1,4}$/.test(bid) || Number(bid) <= 0 || !quantity || Number(quantity) <= 0 ||
      !/^\d+(\.\d{1,2})?$/.test(quantity) || !Number.isSafeInteger(Math.round(Number(quantity) * 100)))
    throw Error('Invalid depth')
  return { ticks: Math.round(Number(bid) * 10000), quantity }
}

async function bookQuote(url: string, ticker: string) {
  const response = await fetch(url+'/orderbook?depth=1', {
    cache:'no-store', credentials:'omit', redirect:'error', signal:AbortSignal.timeout(4300),
  })
  if (!response.ok) throw Error('Depth unavailable')
  const data = await response.json()
  // HTTP freshness bounds transport delay. No matching-engine time is reported.
  const age = response.headers.get('age'), elapsed = Date.now() - Date.parse(response.headers.get('date') || '')
  if (!(elapsed >= -2000 && elapsed < 5000) || (age !== null && age !== '0')) throw Error('Stale depth')
  if (data?.ticker != null && data.ticker !== ticker) throw Error('Wrong order book')
  const book = data?.orderbook_fp
  // An exchange with no opposing bids is normal near expiry. Continue
  // polling at rollover instead of treating an empty book as an outage.
  if (Array.isArray(book?.yes_dollars) && Array.isArray(book?.no_dollars)
      && (!book.yes_dollars.length || !book.no_dollars.length)) return null
  const yes = topBid(book?.yes_dollars), no = topBid(book?.no_dollars)
  const spread = 10000 - yes.ticks - no.ticks
  if (spread <= 0) throw Error('Locked or crossed book')
  const dollars = (ticks: number) => (ticks / 10000).toFixed(4)
  return {
    yes_bid: dollars(yes.ticks), yes_ask: dollars(10000 - no.ticks), yes_bid_size: yes.quantity, yes_ask_size: no.quantity,
    no_bid: dollars(no.ticks), no_ask: dollars(10000 - yes.ticks), spread: dollars(spread), quote_source: 'orderbook_fp' as const,
  }
}

// The open-markets list may be cached upstream for 15 seconds. Use it for discovery
// only. Recheck the specific contract alongside each depth read and never substitute
// a list price when depth, status, identity or settlement terms cannot be confirmed.
async function readQuarterBook(series: string, windowId: number) {
  const listed = await cached('discover:'+series+':'+windowId, 15000, async () => {
    const q = new URLSearchParams({series_ticker: series, status: 'open', limit: '100'})
    return currentWindow(await get(BASE+'/markets?'+q, 4300), series, Date.now())
  })
  const now = Date.now()
  const fetched_at = new Date(now).toISOString()
  if (!listed || !(Date.parse(listed.open_time) <= now && now < Date.parse(listed.close_time)))
    return {series, market: null, fetched_at}
  const url = BASE+'/markets/'+encodeURIComponent(listed.ticker)
  const [detail, depth] = await Promise.all([get(url, 4300), bookQuote(url, listed.ticker)])
  const market = currentWindow({markets: [detail?.market], cursor: ''}, series, Date.now())
  if (!market || market.ticker !== listed.ticker || market.event_ticker !== listed.event_ticker ||
      Date.parse(market.open_time) !== Date.parse(listed.open_time) || Date.parse(market.close_time) !== Date.parse(listed.close_time) ||
      market.floor_strike !== listed.floor_strike || market.strike_type !== listed.strike_type ||
      market.rules_primary !== listed.rules_primary || market.rules_secondary !== listed.rules_secondary)
    throw Error('Contract changed')
  if (!depth) return {series, market: null, fetched_at}
  return {series, market: {...market, ...depth}, fetched_at}
}

type FeaturedSnapshot = Awaited<ReturnType<typeof readQuarterBook>> & {error?: string}
function checkFeatured(snapshot: FeaturedSnapshot, now: number) {
  const {market, fetched_at} = snapshot
  const age = now - Date.parse(fetched_at)
  if (market && (!(age >= 0 && age < 5000) || now >= Date.parse(market.close_time)))
    return {...snapshot, market: null, error: 'Snapshot expired'}
  return snapshot
}

export async function featuredSnapshot(series: string): Promise<FeaturedSnapshot> {
  if (!featuredSeries.includes(series)) throw Error('Unknown featured series')
  return quarterSnapshot(series)
}

// Called only after fixed-list or catalog membership has been checked.
async function quarterSnapshot(series: string): Promise<FeaturedSnapshot> {
  const windowId = Math.floor(Date.now() / 900000)
  try {
    const snapshot = await cached('depth:'+series+':'+windowId, 1000, () => readQuarterBook(series, windowId))
    return checkFeatured(snapshot, Date.now())
  } catch {
    return {series, market: null, fetched_at: new Date().toISOString(), error: 'Contract or order book unavailable'}
  }
}

export async function terminal(req:any,res:any){
  if(req.method!=='GET')return res.status(405).json({error:'Method not allowed'});
  const view=req.query?.view;
  const cursor=req.query?.cursor??'';
  if(typeof cursor!=='string'||cursor.length>2048)return res.status(400).json({error:'Invalid cursor'});
  try{
    if(view==='quarter'){
      const series=req.query?.series
      if(series === 'featured'){
        const rows = await Promise.all(featuredSeries.map(featuredSnapshot))
        const now = Date.now()
        // A slower sibling can outlive both a fast book and the current window.
        const snapshots = rows.map(row => checkFeatured(row, now))
        // Envelope time is assembly time. Each book retains its own request start
        // so that a delayed or missing market cannot expire a fresher sibling.
        return res.status(snapshots.every(s => s.error) ? 502 : 200).json({fetched_at: new Date(now).toISOString(), snapshots})
      }
      if(series!==undefined && !ticket(series)) return res.status(400).json({error:'Invalid series'})
      const catalog=await cached('short-series',300000,async()=>({
        entries:shortSeries(await get(BASE+'/series')),fetched_at:new Date().toISOString()
      }))
      if(series===undefined) return res.status(200).json(catalog)
      if(!catalog.entries.some(([key]:string[])=>key===series))
        return res.status(400).json({error:'Unknown series'})
      const page=await quarterSnapshot(series)
      return res.status(page.error ? 502 : 200).json(page)
    }
    if(view==='catalog'){
      const q=new URLSearchParams({status:'open',limit:'100'});if(cursor)q.set('cursor',cursor);
      const result=await cached('events:'+cursor,60000,async()=>({...normalizeEvents(await get(BASE+'/events?'+q)),retrieved:new Date().toISOString()}));
      return res.status(200).json(result);
    }
    if(view==='contract'){
      const ticker=req.query?.ticker;if(!ticket(ticker))return res.status(400).json({error:'Invalid contract ticker'});
      const result=await cached('contract:'+ticker,10000,async()=>{
        const d=await get(BASE+'/markets/'+encodeURIComponent(ticker));
        const contract=normalizeContract(d?.market);
        if(!contract||contract.ticker!==ticker)throw Error('Contract mismatch');
        return {contract,retrieved:new Date().toISOString()};
      });return res.status(200).json(result);
    }
    if(view==='contracts'){
      const event=req.query?.event;if(!ticket(event))return res.status(400).json({error:'Invalid event'});
      const q=new URLSearchParams({event_ticker:event,status:'open',limit:'100'});if(cursor)q.set('cursor',cursor);
      const result=await cached('contracts:'+event+':'+cursor,20000,async()=>{
        const d=await get(BASE+'/markets?'+q);if(!Array.isArray(d.markets)||typeof d.cursor!=='string')throw Error('Invalid contracts');
        return {contracts:d.markets.map((m:any)=>normalizeContract(m,event)).filter(Boolean),cursor:d.cursor,retrieved:new Date().toISOString()};
      });return res.status(200).json(result);
    }
    if(view==='station'){
      const key=req.query?.city??'nyc';if(typeof key!=='string'||!Object.prototype.hasOwnProperty.call(STATIONS,key))return res.status(400).json({error:'Unknown city'});
      const city=STATIONS[key as keyof typeof STATIONS];
      const result=await cached('station:'+key,30000,async()=>{
        const [o,f,m,a]=await Promise.allSettled([get('https://api.weather.gov/stations/'+city.station+'/observations/latest'),get('https://api.weather.gov/gridpoints/'+city.grid+'/forecast/hourly'),get(BASE+'/markets?series_ticker='+city.series+'&status=open&limit=100'),discussionFor(city.grid.split('/')[0])]);
        const now=Date.now(),obs=o.status==='fulfilled'?stationObservation(o.value.properties,now):null;
        const forecast=f.status==='fulfilled'?hourlyPeriods(f.value,now):[];
        const contracts=m.status==='fulfilled'&&Array.isArray(m.value.markets)?m.value.markets.filter((v:any)=>typeof v.ticker==='string'&&v.ticker.startsWith(city.series+'-')).map((v:any)=>normalizeContract(v)).filter(Boolean):[];
        return {city:{key,...city},discussion:a.status==="fulfilled"?a.value:null,observation:obs,forecast,forecast_updated:f.status==='fulfilled'?stamp(f.value?.properties?.updateTime):null,contracts,more_contracts:m.status==='fulfilled'&&!!m.value.cursor,errors:[!obs?'observation':null,!forecast.length?'forecast':null,m.status!=='fulfilled'||!Array.isArray(m.value?.markets)?'contracts':null].filter(Boolean),retrieved:new Date(now).toISOString()};
      });return res.status(200).json(result);
    }
    return res.status(400).json({error:'Unknown research view'});
  }catch{return res.status(502).json({error:'Research feed unavailable. No substitute data.'})}
}
