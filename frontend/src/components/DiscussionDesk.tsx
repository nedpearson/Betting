import { AstraReview } from './AstraReview';
import React,{useState} from 'react';
const btn='min-h-11 rounded-xl border border-cyan-500/30 bg-cyan-500/10 px-3 py-2 text-sm font-semibold text-cyan-200';
const input='w-full rounded-xl border border-slate-700 bg-slate-950 p-3 text-sm';
export function DiscussionDesk({contextTitle=''}:{contextTitle?:string}={}){
 const [slug,setSlug]=useState(''),[data,setData]=useState<any>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const [manual,setManual]=useState(''),[notes,setNotes]=useState<string[]>([]);
 const [query,setQuery]=useState(contextTitle.slice(0,300)),[matches,setMatches]=useState<any[]>([]),[searching,setSearching]=useState(false),[searched,setSearched]=useState(false),[searchError,setSearchError]=useState('');
 async function findMatches(){
  setSearching(true);setSearched(false);setSearchError('');setMatches([]);
  try{const r=await fetch('/api/markets?'+new URLSearchParams({view:'discussion_search',q:query.trim()}),{cache:'no-store'});if(!r.ok)throw Error('Search unavailable');const d=await r.json();if(!Array.isArray(d.events))throw Error('Invalid results');setMatches(d.events);setSearched(true)}
  catch{setSearchError('Public comparison search unavailable. Try the exact event slug or paste source excerpts.')}
  finally{setSearching(false)}
 }
 async function load(selectedSlug=slug){setReview(null);setBatch(0);setGroup(0);setBusy(true);setData(null);setError('');try{const r=await fetch('/api/markets?view=discussion&slug='+encodeURIComponent(selectedSlug.trim()),{cache:'no-store'});if(!r.ok)throw Error('Discussion unavailable');const d=await r.json();if(!Array.isArray(d.comments)||!d.event)throw Error('Invalid discussion');setData(d)}catch{setError('Could not retrieve public comments. Verify the exact event slug.')}finally{setBusy(false)}}
 function importNotes(){setReview(null);setBatch(0);setGroup(0);const seen=new Set<string>();setNotes(manual.split(/\n\s*\n/).map(x=>x.trim()).filter(x=>{const k=x.toLowerCase().replace(/\s+/g,' ');if(!k||seen.has(k))return false;seen.add(k);return true}).slice(0,40))}
 const [review,setReview]=useState<any>(null),[reviewBusy,setReviewBusy]=useState(false),[reviewError,setReviewError]=useState(''),[batch,setBatch]=useState(0);
 const excerpts=(data?.comments||[]).map((c:any)=>c.body).concat(notes).filter((s:any)=>typeof s==='string'&&s.trim()).map((s:string)=>s.slice(0,1800));
 const [group,setGroup]=useState(0);
 const publicTexts:string[]=[
   ...notes.map(note=>'Imported public excerpt · '+note),
   ...(data?.comments||[]).filter((c:any)=>typeof c.body==='string'&&c.body.trim()).map((c:any)=>'Public comment · '+(c.created||'Date unknown')+' · '+c.body),
 ];
 const groups=Math.ceil(publicTexts.length/5);
 const topic=[contextTitle&&'Market · '+contextTitle,data?.event?.title&&'Comparison event · '+data.event.title].filter(Boolean).join(' / ');
 const batchCount=Math.ceil(excerpts.length/20);
 async function runReview(){
  setReviewBusy(true);setReview(null);setReviewError('');
  try{
   const r=await fetch('/api/markets?view=evidence_review',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({excerpts:excerpts.slice(batch*20,batch*20+20)})});
   if(r.status===503){setReviewError('AI review requires server-side API activation. No analysis fabricated.');return}
   if(!r.ok)throw Error('Review failed');
   const d=await r.json();if(!Array.isArray(d.items)||d.probability_weight!==0)throw Error('Unexpected response');setReview(d);
  }catch{setReviewError('AI evidence review unavailable.')}
  finally{setReviewBusy(false)}
 }
 return <section aria-label="Discussion evidence" className="rounded-2xl border border-slate-800 bg-slate-950/75 p-4 sm:p-5 space-y-3">
 <h3 className="text-lg font-bold text-white">Discussion evidence &amp; source quality</h3>
 <p className="text-sm text-slate-300">Research leads for any category. Comments do not change model probabilities unless claims are independently corroborated and their incremental forecasting value is validated. Likes, popularity and self-reported expertise are not proof.</p>
 <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-sm text-amber-200">Comment probability weight: 0 until validated. No AI credibility or trading score is inferred from an anonymous account.</div>
 {contextTitle&&<p className="text-xs text-cyan-200">Research context: {contextTitle}</p>}
 <label className="block text-sm">Find public comparison events<input className={input+' mt-1'} maxLength={300} value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search event title or topic"/></label>
 <button type="button" className={btn} disabled={searching||query.trim().length<3} onClick={findMatches}>{searching?'Searching...':'Search public discussions'}</button>
 {searchError&&<p role="alert" className="text-amber-200">{searchError}</p>}
 {searched&&<p className="text-xs text-slate-400">{matches.length} open comparison candidates. Confirm the event, dates and settlement definitions yourself; matches are not established.</p>}
 {matches.map(m=><button type="button" className="block text-left w-full rounded-lg bg-slate-900 p-3 text-sm" disabled={busy} key={m.slug} onClick={()=>{setSlug(m.slug);void load(m.slug)}}>{m.title}<span className="block text-xs text-slate-400">{m.end_date||'End date unavailable'} - Load comments</span></button>)}
 <label className="block text-sm">Public comparison-event slug<input className={input+' mt-1'} value={slug} onChange={e=>setSlug(e.target.value)} placeholder="Exact Polymarket event slug"/></label>
 <button className={btn} disabled={busy||!slug.trim()} onClick={()=>load()}>{busy?'Loading comments…':'Load public discussion'}</button>
 {error&&<p role="alert" className="text-amber-200">{error}</p>}
 {data&&<div className="space-y-2"><h4 className="font-bold">{data.event.title}</h4><p className="text-xs text-slate-400">Compare event definitions manually; not assumed equivalent. Retrieved {data.retrieved}. {data.comments.length} distinct comments; {data.excluded} excluded. {data.possibly_truncated?'First page only.':''}</p><details><summary className="cursor-pointer text-sm">Comparison event description</summary><p className="whitespace-pre-wrap text-sm text-slate-300">{data.event.description||'Unavailable'}</p></details>
 <div className="max-h-96 overflow-auto space-y-2">{data.comments.map((c:any)=><article key={c.id} className="rounded-xl border border-slate-800 p-3"><p className="text-xs text-cyan-300">{c.classification.replaceAll('_',' ')} · {c.created}</p><p className="mt-1 whitespace-pre-wrap break-words text-sm">{c.body}</p><p className="mt-2 text-xs text-slate-400">{c.flags.join(' · ')||'No evidence of corroboration.'}</p></article>)}</div>{!data.comments.length&&<p>No eligible comments returned.</p>}</div>}
 <label className="block text-sm">Paste public comments or research excerpts from other sources, including news (separate with blank lines)<textarea className={input+' mt-1'} rows={4} maxLength={20000} value={manual} onChange={e=>setManual(e.target.value)} placeholder="Include source, date and exact claim. Do not paste private information."/></label>
 <button className={btn} disabled={!manual.trim()} onClick={importNotes}>Review distinct excerpts</button>
 {notes.map((n,i)=><article key={i} className="rounded-xl bg-slate-900 p-3 text-sm whitespace-pre-wrap break-words"><p className="text-xs text-amber-200">Unverified excerpt {i+1} · source check required</p>{n}</article>)}
 {groups>1&&<label className="block text-xs">Astra excerpts
   <select className={input+' mt-1'} value={group} onChange={e=>setGroup(Number(e.target.value))}>
     {Array.from({length:groups},(_,i)=><option key={i} value={i}>{i*5+1}–{Math.min(i*5+5,publicTexts.length)} of {publicTexts.length}</option>)}
   </select>
 </label>}
 {groups>0&&<AstraReview key={group} title="News and discussion" input={{domain:'discussion',evidence:[topic,...publicTexts.slice(5*group,5*group+5)]}}/>}
 <div className="rounded-xl border border-cyan-500/30 p-3 space-y-2">
  <h4 className="font-bold text-cyan-200">AI evidence review</h4>
  <p className="text-xs text-slate-400">On demand, up to 20 excerpts per batch. Sends selected public text to the configured AI provider; API usage may incur charges. No private account information or licensed weather data should be included. AI flags claims for checking, not verified expertise or probabilities.</p>
  {batchCount>0&&<><label className="block text-xs">Batch <select className={input} value={Math.min(batch,batchCount-1)} onChange={e=>{setBatch(Number(e.target.value));setReview(null)}}>{Array.from({length:batchCount},(_,i)=><option key={i} value={i}>{i+1} of {batchCount}</option>)}</select></label><button className={btn} disabled={reviewBusy||batch>=batchCount} onClick={runReview}>{reviewBusy?'Reviewing…':'Review selected public excerpts with AI'}</button></>}
  {!batchCount&&<p className="text-xs text-slate-400">Load comments or import public excerpts to begin.</p>}
  {reviewError&&<p role="alert" className="text-amber-200 text-sm">{reviewError}</p>}
  {review&&<div className="space-y-2"><p className="text-xs text-slate-400">{review.model} · Not independently verified · probability weight 0</p>{review.items.map((x:any)=><article key={x.index} className="rounded-lg bg-slate-900 p-3 text-sm"><p className="text-cyan-200 text-xs">Excerpt {x.index} · {x.classification}</p><p>{x.claim}</p><p className="text-slate-400">Check: {x.verification_needed}</p></article>)}<p className="text-xs text-slate-400">{review.limitations}</p></div>}
 </div>
 <details><summary className="cursor-pointer text-sm font-semibold">Source verification checklist</summary><p className="mt-2 text-sm text-slate-300">Weather: NWS forecast discussions, station reports and private minuteTemp. Economics: BLS, BEA, Federal Reserve. Sports: official leagues and injury reports. Politics: official election authorities and primary records. Crypto: exchange data and official settlement references. Other categories: named contract resolution authority first. Check dates, definitions, conflicts of interest, corroboration and duplicates.</p></details>
 </section>
}
