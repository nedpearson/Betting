import React,{useMemo,useState} from 'react';
import type {Market,WatchlistActions} from '../types';
import {QuotePercentages} from './ContractReview';
import {MarketReviewPanel} from './MarketReviewPanel';
import {quoteNumber} from '../quoteMath';

const cents=(x:unknown)=>{const n=quoteNumber(x);return n===null?'Unavailable':(n*100).toFixed(1)+'¢'};
export function MarketOverview({markets,refreshing,onRefresh,onWeather,watchlist}:{markets:Market[];refreshing:boolean;onRefresh:()=>void;onWeather:()=>void;watchlist:WatchlistActions}){
 const [query,setQuery]=useState(''),[category,setCategory]=useState('ALL'),[limit,setLimit]=useState(24);
 const [selected,setSelected]=useState<Market|null>(null);
 const categories=useMemo(()=>['ALL',...Array.from(new Set(markets.map(m=>m.category||'General'))).sort()],[markets]);
 const rows=markets.filter(m=>(category==='ALL'||(m.category||'General')===category)&&(m.title+' '+m.ticker+' '+(m.yes_sub_title||'')).toLowerCase().includes(query.trim().toLowerCase()));
 return <section aria-label="Market overview" className="space-y-5">
  <div className="rounded-3xl bg-[#0c1114] border border-zinc-800 p-5 sm:p-6 space-y-3">
   <div className="flex flex-wrap justify-between gap-3 items-center"><div><h2 className="text-2xl font-black text-white">Market overview</h2><p className="text-sm text-zinc-400 mt-1">Browse the current tracked exchange snapshot. No independently certified forecast or trade selection is available.</p></div><button type="button" onClick={onRefresh} disabled={refreshing} className="min-h-11 rounded-xl border border-zinc-700 px-4 text-sm text-zinc-200">{refreshing?'Refreshing…':'Refresh markets'}</button></div>
   <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-sm text-amber-200">Live purchases are unavailable in this release. Market quotes are not independent AI probabilities. Use your own Kalshi account for trading.</div>
   <label className="block text-sm text-zinc-300">Search markets<input value={query} onChange={e=>{setQuery(e.target.value);setLimit(24)}} placeholder="Title, city or ticker" className="mt-1 w-full min-h-11 rounded-xl border border-zinc-700 bg-zinc-950 px-3"/></label>
   <div className="flex flex-wrap gap-2" aria-label="Market categories">{categories.map(c=><button type="button" key={c} aria-pressed={category===c} onClick={()=>{setCategory(c);setLimit(24)}} className={'rounded-xl border px-3 py-2 text-sm '+(category===c?'bg-emerald-500 text-zinc-950 border-emerald-500 font-bold':'bg-zinc-900 border-zinc-800 text-zinc-200')}>{c==='ALL'?'All categories':c} ({c==='ALL'?markets.length:markets.filter(m=>(m.category||'General')===c).length})</button>)}</div>
   <button type="button" onClick={onWeather} className="min-h-11 rounded-xl border border-sky-500/30 bg-sky-500/10 px-4 text-sm text-sky-200">Open integrated weather intelligence</button>
   <p className="text-xs text-zinc-400">{rows.length} matching / {markets.length} tracked contracts. This is not the entire exchange catalog. Use Discover for additional event pages.</p>
  </div>
  {selected&&<MarketReviewPanel key={selected.ticker} market={selected} onClose={()=>setSelected(null)}/>}
  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
   {rows.slice(0,limit).map(m=><article key={m.ticker} className="rounded-3xl bg-[#0c1114] border border-zinc-800 p-5 space-y-3">
    <div className="flex flex-wrap justify-between gap-2 text-xs"><span className="text-emerald-300">{m.category||'General'}</span><span className="text-zinc-400">{m.is_stale?'STALE SNAPSHOT':'Quote source time unverified'}</span></div>
    <h3 className="font-bold text-lg text-white break-words">{m.title}</h3><p className="text-xs text-zinc-400 break-words">{m.yes_sub_title||m.ticker}</p>
    <QuotePercentages market={{ticker:m.ticker,yes_bid:m.yes_bid??undefined,yes_ask:m.yes_ask??undefined}}/>
    <div className="grid grid-cols-2 gap-2 text-sm"><div className="rounded-xl bg-emerald-500/10 border border-emerald-500/20 p-3"><span className="block text-xs text-emerald-300">YES bid</span><strong>{cents(m.yes_bid)}</strong></div><div className="rounded-xl bg-zinc-900 border border-zinc-700 p-3"><span className="block text-xs text-zinc-300">YES ask</span><strong>{cents(m.yes_ask)}</strong></div></div>
    <p className="text-xs text-zinc-400 break-all">{m.ticker} · {m.status||'Unknown status'} · closes {m.close_time||'Unknown'}</p>
    <button type="button" className="w-full min-h-11 rounded-xl border border-cyan-500/30 bg-cyan-500/10 text-cyan-200 font-bold" onClick={()=>setSelected(m)}>Review contract &amp; evidence</button>
    <button type="button" aria-pressed={watchlist.isWatchlisted(m.ticker)} aria-label={(watchlist.isWatchlisted(m.ticker)?'Remove ':'Add ')+m.ticker+(watchlist.isWatchlisted(m.ticker)?' from':' to')+' watchlist'} disabled={watchlist.watchlistLoading} onClick={()=>watchlist.onToggleWatchlist(m.ticker)} className="w-full min-h-11 rounded-xl border border-amber-500/30 text-amber-200 disabled:opacity-50">{watchlist.isWatchlisted(m.ticker)?'Saved to my watchlist':'Add to my watchlist'}</button>
   </article>)}
  </div>
  {!rows.length&&<p role="status" className="rounded-xl border border-zinc-800 p-4 text-zinc-400">{refreshing?'Loading market snapshot…':markets.length?'No markets match this filter.':'Market snapshot unavailable. Refresh to retry.'}</p>}
  {rows.length>limit&&<button type="button" className="min-h-11 rounded-xl border border-zinc-700 px-4 text-zinc-200" onClick={()=>setLimit(n=>n+24)}>Show more markets</button>}
 </section>
}
