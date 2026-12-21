import { AstraReview } from './AstraReview'
import { ContractReview } from './ContractReview'
import { quoteNumber } from '../quoteMath'
import { useState } from 'react'
import { useLiveSession, usePage } from './liveSession'
import {readQuarter, type QuarterSnapshot} from '../quarterHighlights'
import {quarterForecast} from '../quarterForecast'
import {QuarterForecast, quarterForecastEvidence} from './QuarterForecast'

type Catalog = {entries:[string,string][], fetched_at:string}
type Snapshot = QuarterSnapshot
const endpoint='/api/markets?view=quarter'
const price=(s:string|null)=>s && Number(s)>0 && Number(s)<1 ? '$'+s : '—'

export function QuarterWatch({startOpen=false}:{startOpen?: boolean}){
  const [enabled,toggle]=useState(startOpen)
  const [series,select]=useState('')
  return <section className="rounded-2xl border border-slate-800 bg-slate-950 p-4">
    <button className="min-h-11 font-bold text-cyan-200" aria-expanded={enabled}
      onClick={()=>toggle(!enabled)}>15 Min · {enabled?'Stop watching':'Watch recurring markets'}</button>
    {enabled && <Session series={series} select={select}/>}
  </section>
}
type Selection={series:string,select:(s:string)=>void}
function Session(props:Selection){
  const {online,version,now}=useLiveSession()
  return online ? <Watch key={version} {...props} now={now}/> : <p>Paused until connected and visible.</p>
}
function Watch({series,select,now}:Selection & {now:number}){
  const catalog=usePage<Catalog>(endpoint,60000,370000,now)
  const entries=Array.isArray(catalog.page?.entries)?catalog.page.entries:[]
  const active=entries.some(([key])=>key===series)
  const feed=usePage<Snapshot>(active?endpoint+'&series='+encodeURIComponent(series):'',2000,5000,now,16000)
  const m=active && feed.page?.series===series ? feed.page.market : null
  const clock=Math.max(now,Date.now())
  const seconds=m?Math.ceil((Date.parse(m.close_time)-clock)/1000):0
  const visible=m && seconds>0 && Date.parse(m.open_time)<=clock && m.status==='active'
    && typeof m.event_ticker==='string' && typeof m.ticker==='string'
    && typeof m.rules_primary==='string' && m.rules_primary.trim() && Number.isFinite(m.floor_strike)
    && m.event_ticker.startsWith(series+'-') && m.ticker.startsWith(m.event_ticker+'-')
    && Date.parse(m.close_time)-Date.parse(m.open_time)===900000
  const checked=visible && feed.page ? readQuarter(feed.page,clock) : null
  const estimate=quarterForecast(checked)
  const reference=checked ? 'YES midpoint '+Number((100*checked.midpoint).toFixed(3))+'%. '+
    (estimate ? quarterForecastEvidence(checked) : 'No supported historical forecast for this series and time.') : ''
  return <div className="space-y-3 text-sm">
    <p className="text-slate-400">Read only · Polling every 2 seconds. Exchange quote age and settlement benchmark unverified.</p>
    <select aria-label="15 minute series" className="w-full min-h-11 rounded-lg bg-slate-900 px-2" value={active?series:''} onChange={e=>select(e.target.value)}>
      <option value="">{catalog.error || (!catalog.page?'Loading series…':entries.length?'Choose a series':'No matching series')}</option>
      {entries.map(([id,title])=><option key={id} value={id}>{title} · {id}</option>)}
    </select>
    {active && (!visible ? <p role="status">{feed.error || 'Waiting for a single active window with rules, a strike and two-sided quotes.'}</p> :
      <article key={m.ticker} className="space-y-2 break-words">
        <div className="flex flex-wrap justify-between gap-2 text-lg font-bold">
          <h3>{m.title}</h3><time className="tabular-nums text-cyan-200">{Math.floor(seconds/60)}:{String(seconds%60).padStart(2,'0')}</time>
        </div>
        <p className="break-all">{m.event_ticker} · {m.ticker}</p>
        <p>{m.open_time} → {m.close_time}</p>
        <p>Floor strike {m.floor_strike} · {m.strike_type} · Volume {m.volume??'—'}</p>
        <p>YES bid / ask {price(m.yes_bid)} / {price(m.yes_ask)}</p>
        <p>NO bid / ask {price(m.no_bid)} / {price(m.no_ask)}</p>
        <p className="text-xs text-slate-400">Snapshot request started {feed.page?.fetched_at}</p>
        <details><summary>Settlement rules</summary><p>{m.rules_primary}</p><p>{m.rules_secondary}</p></details>
        {checked && (estimate ? <QuarterForecast row={checked}/> :
          <p className="text-xs text-zinc-300">{reference} This price alone cannot establish an advantage.</p>)}
        <AstraReview title="15-minute risks" input={{domain:series==='KXBTC15M'?'btc':'market',
          evidence:[m.ticker+' · '+m.title+' · '+m.open_time+' to '+m.close_time+' · '+m.strike_type+' '+m.floor_strike,
            m.rules_primary,m.rules_secondary,'Book requested '+feed.page?.fetched_at+'. Exchange quote age unknown.',reference],
          yesBid:quoteNumber(m.yes_bid),yesAsk:quoteNumber(m.yes_ask)}}/>
        <ContractReview market={m}/>
      </article>)}
  </div>
}
