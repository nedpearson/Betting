import React,{useState} from 'react';
import {quotePercent,quoteNumber,scenarioAmount} from '../quoteMath';
type Quote={ticker:string;yes_bid?:string;yes_ask?:string;no_bid?:string;no_ask?:string;status?:string;close_time?:string};
const pct=(x:number)=>x.toFixed(1)+'%';
export function QuotePercentages({market}:{market:Quote}){
 const p=quotePercent(market);
 return <div className="mt-2 flex flex-wrap gap-2 text-xs" aria-label="Market-implied percentages">
 <span className="rounded-lg bg-slate-900 border border-slate-700 px-3 py-2">YES <strong className="text-cyan-200">{p?pct(p.yes):'Unavailable'}</strong></span>
 <span className="rounded-lg bg-slate-900 border border-slate-700 px-3 py-2">NO <strong className="text-cyan-200">{p?pct(p.no):'Unavailable'}</strong></span>
 <span className="self-center text-slate-400">Exchange midpoint, not AI forecast</span>
 </div>;
}
export function ContractReview({market}:{market:Quote}){
 const [side,setSide]=useState<'yes'|'no'|null>(null),[quantity,setQuantity]=useState(''),[copied,setCopied]=useState(false);
 const ask=side==='yes'?market.yes_ask:side==='no'?market.no_ask:null;
 const q=/^\d+$/.test(quantity)?Number(quantity):null;
 const values=scenarioAmount(ask,q);
 const usd=(x:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',minimumFractionDigits:2,maximumFractionDigits:4}).format(x);
 const closed=!['open','active'].includes(market.status||'')||!market.close_time||!Number.isFinite(Date.parse(market.close_time))||Date.parse(market.close_time)<=Date.now();
 return <section aria-label="Contract review" className="mt-3 rounded-xl border border-slate-700 p-3 space-y-3">
 <h4 className="font-bold">Contract review</h4>
 <p className="text-sm text-amber-200">Independent forecast probability: not certified. Live order submission is disabled in this research release.</p>
 <p className="text-xs text-slate-400">{closed?'Market status or closing time is not verified as open. ':''}Quote timestamp and available fill are unverified. Illustrative arithmetic only; no order is created.</p>
 <div className="grid grid-cols-2 gap-2">{(['yes','no'] as const).map(s=>{const a=quoteNumber(s==='yes'?market.yes_ask:market.no_ask);return <button type="button" key={s} aria-pressed={side===s} disabled={a===null||a<=0||a>=1} onClick={()=>setSide(s)} className={'min-h-12 rounded-xl border p-2 text-sm disabled:opacity-50 '+(side===s?'border-cyan-400 bg-cyan-950':'border-slate-700 bg-slate-900')}>Review {s.toUpperCase()}<span className="block text-xs">{a!==null?usd(a):'No quote'}</span></button>})}</div>
 <label className="block text-sm">Example contract quantity<input type="number" min="1" max="10000" step="1" inputMode="numeric" value={quantity} onChange={e=>setQuantity(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 p-2" placeholder="Enter quantity"/></label>
 {values&&<div className="grid grid-cols-2 gap-2 text-sm" aria-label="Illustrative payout calculation">{[['Cost before fees',values.cost],['Maximum loss before fees',values.maxLoss],['Gross payout if correct',values.payout],['Gain if correct before fees',values.gainIfWin]].map(([k,v])=><div key={String(k)} className="rounded-lg bg-slate-900 p-2"><p className="text-xs text-slate-400">{k}</p><strong>{usd(Number(v))}</strong></div>)}</div>}
 <p className="text-xs text-slate-400">Fees vary by market. Actual price, fill, fees and availability must be checked at the exchange. No funds are committed here.</p>
 <button type="button" className="rounded-lg border border-slate-600 px-3 py-2 text-xs" onClick={async()=>{try{await navigator.clipboard.writeText(market.ticker);setCopied(true)}catch{setCopied(false)}}}>{copied?'Ticker copied':'Copy contract ticker'}</button>
 </section>;
}
