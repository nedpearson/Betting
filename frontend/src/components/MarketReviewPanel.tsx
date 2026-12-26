import React,{useEffect,useRef,useState} from 'react';
import type {Market,Opportunity} from '../types';
import {closeLabel,eligibleModelReview} from '../marketPresentation';
import {ContractReview,QuotePercentages} from './ContractReview';
import {MinuteTempPanel} from './MinuteTempPanel';
import {DiscussionDesk} from './DiscussionDesk';
import {weatherCityForTicker} from '../researchContext';
import {isWeatherTicker} from '../weatheredge';
import {ContractAstra} from './AstraReview';
import {useWeatherOdds} from '../weatherOddsStore';
import {checkedDetail} from '../pickQuality';
import {pct} from '../oddsReasoning';
import type {WeatherHighlights} from './WeatherDecision';
import {WeatherOddsCard} from './WeatherOddsCard';
import {cityForTicker as oddsCity} from '../weatherOdds';

export function MarketReviewPanel({market,opportunity,highlights,refreshRevision=0,focusNonce=0,onClose,client=false}:{client?:boolean;highlights?:WeatherHighlights;market:Market;opportunity?:Opportunity;refreshRevision?:number;focusNonce?:number;onClose:()=>void}){
 const root=useRef<HTMLElement>(null);
 const [detail,setDetail]=useState<any>(null),[nws,setNws]=useState<any>(null),[failed,setFailed]=useState(false),[nwsFailed,setNwsFailed]=useState(false);
 const city=weatherCityForTicker(market.ticker);
 const weather=isWeatherTicker(market.ticker)||/weather|climate/i.test(market.category||'');
 useEffect(()=>{
  const c=new AbortController();
  setDetail(current=>current?.contract?.ticker===market.ticker?current:null);
  setFailed(false); setNwsFailed(false);
  const get=async(params:Record<string,string>)=>{
   const r=await fetch('/api/markets?'+new URLSearchParams(params),{cache:'no-store',signal:c.signal});
   if(!r.ok)throw Error('Unavailable');return r.json();
  };
  void get({view:'contract',ticker:market.ticker}).then(d=>{
   if(d?.contract?.ticker!==market.ticker)throw Error('Ticker mismatch');
   if(!c.signal.aborted)setDetail(d);
  }).catch(()=>{if(!c.signal.aborted){setFailed(true);setDetail(null)}});
  if(city)void get({view:'station',city}).then(d=>{
   if(d?.city?.key!==city)throw Error('Station mismatch');
   if(!c.signal.aborted)setNws(d);
  }).catch(()=>{if(!c.signal.aborted){setNwsFailed(true);setNws(null)}});
  return()=>c.abort();
 },[market.ticker,city,refreshRevision,market.yes_ask,market.no_ask]);
 // Scroll on every Review bet tap, including a second tap on the market already open,
 // so the panel above the cards never opens out of sight.
 useEffect(()=>{root.current?.scrollIntoView({behavior:'smooth',block:'start'})},[market.ticker,focusNonce]);
 const observation=nws?.observation;
 const confirmed=checkedDetail(market,detail);
 const odds=useWeatherOdds(market.ticker, confirmed);
 const model=eligibleModelReview(confirmed,opportunity);
 return <section ref={root} aria-label="Contract research desk" className="scroll-mt-24 rounded-3xl border border-emerald-500/25 bg-[#10171a] p-4 sm:p-6 space-y-4">
  <div className="flex items-start justify-between gap-3"><div><p className="text-xs font-semibold text-emerald-300">Bet details</p><h2 className="text-xl font-black text-white mt-1 break-words">{market.title}</h2><p className="mt-1 text-xs text-zinc-400">Closes {closeLabel(market.close_time)}</p></div><button type="button" onClick={onClose} className="rounded-xl border border-zinc-700 px-4 py-2 text-sm">Close review</button></div>
  {oddsCity(market.ticker)&&<WeatherOddsCard key={market.ticker} ticker={market.ticker} market={confirmed} highlights={highlights}/>}
  {weather && !oddsCity(market.ticker) && <p className="rounded-xl border border-amber-500/30 p-3 text-sm text-amber-200">PASS · No matching daily-high model for this contract. MinuteTemp supports daily highs in New York, Chicago, Miami and Los Angeles.</p>}
  {failed?<p role="alert" className="text-amber-200">Contract details unavailable. No prices or rules substituted.</p>:detail?.contract?.ticker!==market.ticker?<p role="status" className="text-zinc-400">Checking exchange contract details…</p>:<>
   <ContractReview market={detail.contract}/>
   {!client && <ContractAstra market={detail.contract} model={model} nws={city && nws?.city?.key===city ? nws : null} odds={odds?.error ? null : odds?.data}/>}
   <details className="rounded-xl border border-zinc-800 p-3"><summary className="cursor-pointer text-sm font-medium">Price details</summary><QuotePercentages market={detail.contract}/><p className="mt-2 text-xs text-zinc-400">Snapshot retrieved {detail.retrieved}. Quote issuance time is unverified.</p></details>
   <details><summary className="font-bold cursor-pointer">Exact exchange settlement rules</summary><p className="mt-2 text-sm whitespace-pre-wrap text-slate-300">{detail.contract.rules_primary||'Primary rule unavailable'}</p><p className="mt-2 text-sm whitespace-pre-wrap text-slate-300">{detail.contract.rules_secondary||''}</p></details>
  </>}
  {model&&<details className="rounded-xl border border-zinc-800 p-3"><summary className="cursor-pointer text-sm font-medium">Model review (uncertified) · {model.action==='BUY_YES'?'YES':'NO'} · {pct(Number(model.estimated_probability))} win chance</summary><p className="mt-2 text-sm text-zinc-300">{model.evidence_summary}</p><p className="mt-2 text-xs text-zinc-500">Model: {model.model}. Experimental model estimate; performance and probability calibration are not independently verified.</p></details>}
  {weather&&!client&&<details className="rounded-xl border border-zinc-800 p-3"><summary className="cursor-pointer text-sm font-medium">Weather data</summary><div className="mt-3 space-y-3"><h3 className="text-lg font-bold text-emerald-200">WeatherEdge · primary weather evidence</h3><p className="text-sm text-slate-400">Private minuteTemp comes first. Public NWS evidence is a separate corroborating source. These observations are not a certified contract-specific forecast or settlement mapping.</p>
   {city?<><MinuteTempPanel key={city} city={city}/><div className="rounded-xl border border-slate-800 p-4"><h4 className="font-bold">Independent NWS corroboration</h4>
    {nwsFailed?<p className="text-amber-200 text-sm">NWS evidence unavailable.</p>:!nws?<p role="status" className="text-slate-400 text-sm">Checking public forecast evidence…</p>:<><p className="text-sm text-slate-300">{nws.city.station} · {typeof observation?.temperature_f==='number'?observation.temperature_f.toFixed(1)+' °F':'Observation unavailable'} · {observation?.time||'Timestamp unavailable'}</p><p className="text-xs text-slate-400">Forecast update: {nws.forecast_updated||'Unavailable'}</p>{nws.discussion?<details><summary className="cursor-pointer text-sm font-bold mt-2">Official forecast discussion · {nws.discussion.issued}</summary><pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words text-xs mt-2">{nws.discussion.text}</pre></details>:<p className="text-sm text-slate-400">Official forecast discussion unavailable.</p>}</>}
   </div></>:<p className="text-amber-200 text-sm">This contract has no supported minuteTemp city mapping. No unrelated station substituted.</p>}
  </div></details>}
  {!client && <details className="rounded-xl border border-zinc-800 p-3"><summary className="cursor-pointer text-sm font-medium">More research</summary><div className="mt-3"><DiscussionDesk key={market.ticker} contextTitle={market.title}/></div></details>}
 </section>
}
