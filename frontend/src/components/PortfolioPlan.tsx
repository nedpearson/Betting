import { useState } from 'react';
import { policyReview, type Monitor } from './ExitAlerts';
import { positionPlan, type PlanMode } from '../positionPlan';
import { positionRisk } from '../portfolioRisk';
import type { ScenarioRange } from '../portfolioScenarios';
import type { PortfolioSummary } from '../types';
import { agoLabel } from '../weatherOddsStore';
import { holdingMarketUrl, isQuarterHolding, researchWeather } from './PositionExitGuide';
import { portfolioCount as count, portfolioMoney, resultCents, settlementResult } from './portfolioDisplay';
import type { PortfolioHolding } from './usePortfolioHoldings';

type Label = { name:string; date:string|null; };
type Props = { monitor?:Monitor|null; holdings:PortfolioHolding[]; account:PortfolioSummary; labels?:Map<string,Label> };
const cents = (p:number) => Number((p*100).toFixed(2)) + '¢';
const money = (p:number) => '$' + (Math.abs(resultCents(p))/100).toFixed(2);
const modes = {protect:'Reduce risk', value:'Model value', exit:'Exit preview'} as const;
const scenarios = {protect:'Matched sizes', value:'Model comparison', exit:'Bid depth'} as const;

function Result({n}:{n:number}) {
  const tone = resultCents(n) < 0 ? 'text-rose-300' : resultCents(n) > 0 ? 'text-emerald-300' : 'text-zinc-200';
  return <strong className={tone}>{settlementResult(n)}</strong>;
}

function Range({range, title, highlight=false}:{range:ScenarioRange;title:string;highlight?:boolean}) {
  return <div className={'grid grid-cols-[1.3fr_1fr_1fr] items-center gap-1 rounded-lg px-2 py-2 sm:px-3 ' +
    (highlight ? 'border border-emerald-300/25 bg-emerald-300/5' : 'border border-transparent bg-black/20')}>
    <span className="text-xs font-medium text-zinc-200 sm:text-sm">{title}</span>
    <span className="text-right"><Result n={range.worst}/></span>
    <span className="text-right"><Result n={range.best}/></span>
    {range.bestIfPendingLose != null && <span className="col-span-3 text-right text-xs text-zinc-400">
      Best if {range.pending === 1 ? 'the pending bet loses' : 'all pending bets lose'} <Result n={range.bestIfPendingLose}/>
    </span>}
  </div>;
}

export function PortfolioPlan({holdings,account,labels,monitor}:Props) {
  const [mode,setMode] = useState<PlanMode>('protect');
  const now = holdings[0]?.now;
  if (!holdings.length) return null;
  const plan = holdings.length === account.open_positions_count && positionRisk(account,now)
    ? positionPlan(holdings,now,mode) : null;
  if (!plan) return <div role="status" className="rounded-xl border border-amber-200/25 p-4 text-sm text-amber-100">
    Portfolio plan paused. Refresh My Bets for a complete, recent account snapshot with matching sizes, costs and fees.
  </div>;
  const {before,after,atLimits,steps,boundsOnly} = plan;
  const research = holdings.some(h=>isQuarterHolding(h) || researchWeather(h));
  const exits = steps.filter(s => s.sale).length;
  const showLimits = (['worst','best','bestIfPendingLose'] as const).some(key =>
    after[key] != null && resultCents(after[key]) !== resultCents(atLimits[key]));
  const policies = steps.map(({sale,action},i) => {
    const {bet,book} = holdings[i];
    if (research || mode !== 'protect' || !monitor || !bet.side) return null;
    const linked = holdings.filter(h=>book?.group?.outcomes?.includes(h.bet.ticker)).length > 1;
    return policyReview(monitor,bet.ticker,bet.side.toUpperCase(),bet.contracts,
      sale ? (sale.remaining ? 'PARTIAL':'FULL') : action,linked?'MATCH_NO':'VALUE',now);
  });
  const reviews = policies.filter(Boolean).length;
  const partial = steps.some(s=>s.action==='WAIT' || (mode==='exit' && s.sale?.remaining > 0));
  return <section aria-label="Portfolio plan" className="min-w-0 space-y-3 rounded-2xl border border-zinc-700 bg-zinc-900/60 p-3 text-sm tabular-nums [overflow-wrap:anywhere] sm:p-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h3 className="text-lg font-semibold tracking-tight">{research ? 'Portfolio scenarios' : 'Portfolio plan'} <span className="text-xs font-normal text-zinc-400">· {holdings.length} positions · {after.pending} pending</span></h3>
        {research ? <p className="text-sm text-amber-200">Research only · Hypothetical fills. No recommended trades.</p>
          : <p className="text-xs text-zinc-400">Updates every 15s · Manual orders only · {reviews ? reviews + ' with Astra strategy review' : mode==='protect' ? 'Live rules · No current Astra confirmation' : 'Local comparison'}</p>}
      </div>
      <div role="group" aria-label="Compare plans" className="inline-flex max-w-full flex-wrap gap-1 rounded-xl bg-black/25 p-1">
        {(Object.keys(modes) as PlanMode[]).map(m=><button type="button" key={m} onClick={()=>setMode(m)}
          aria-pressed={mode===m} className={'rounded-lg px-2 py-2 text-xs font-medium sm:px-3 sm:text-sm ' +
          (mode===m ? 'bg-sky-300/15 text-sky-200' : 'text-zinc-400 hover:text-white')}>{research ? scenarios[m] : modes[m]}</button>)}
      </div>
    </div>
    <div className="grid items-center gap-3 lg:grid-cols-[1fr_1fr] lg:gap-6">
      <div className="space-y-1 text-sm sm:text-base">
        <div className="grid grid-cols-[1.3fr_1fr_1fr] gap-1 px-2 text-xs text-zinc-400 sm:px-3">
          <span>P&amp;L after fees</span><span className="text-right">Worst case</span><span className="text-right">Best case</span>
        </div>
        <Range title="No fills" range={before}/>
        {!!exits && <Range title="At quoted bids" range={after} highlight={!research}/>}
        {showLimits && <Range title="At lowest bids" range={atLimits}/>}
        {!!exits && <p className="px-2 pt-1 text-xs text-zinc-400 sm:px-3">
          {showLimits ? 'Both sale rows assume the full shown quantities fill, at current bids or at each minimum price.'
            : 'The estimate assumes all shown quantities fill at current bids.'} Partial fills change the range.
        </p>}
      </div>
      <div className="space-y-1 text-sm text-zinc-300">
        <p className="font-semibold text-zinc-100">{exits ? <>
          At quoted bids · {money(after.proceeds)} cash back after {money(after.fees)} in estimated sale fees
        </> : 'No fills in this scenario'}</p>
        {!!exits && <p>Change in worst case <Result n={after.worst-before.worst}/> · Best case <Result n={after.best-before.best}/></p>}
        <p className="text-xs leading-relaxed text-zinc-400">{mode==='protect'
          ? 'This simulation prices the unmatched NO contracts in linked brackets. Single positions use the model comparison.'
          : mode==='value' ? 'This simulation counts bids above the modeled payout after fees. Coverage across linked bets can change.'
          : 'This scenario uses all available bids up to the held size, regardless of the forecast.'}</p>
        {partial && <p className="text-xs text-amber-200">Unpriced or unsold contracts stay in the settlement range.</p>}
        {boundsOnly && <p className="text-xs text-amber-200">Conservative bounds. Unverified events are counted separately, so the extremes may be unreachable.</p>}
      </div>
    </div>
    <div className="divide-y divide-zinc-800 border-y border-zinc-800">
      {steps.map(({action,sale,reason,target},i)=>{
        const h=holdings[i], bet=h.bet, label=labels?.get(bet.ticker);
        const link=holdingMarketUrl(h);
        const name=label?.name || bet.title;
        const change = sale && h.settlement?.expected != null ? sale.proceeds - sale.quantity*h.settlement.chance : null;
        return <div key={bet.ticker} className="grid min-w-0 gap-1.5 py-3 lg:grid-cols-[1fr_1.4fr_1.65fr] lg:gap-4">
          <div>
            {link ? <a href={link} target="_blank" rel="noopener noreferrer" className="font-medium text-sky-200 underline decoration-sky-300/30 underline-offset-4 hover:text-white">{name} ↗</a> : <strong>{name}</strong>}
            <span className="ml-2 text-xs text-zinc-400 lg:ml-0 lg:block">{label?.date && label.date+' · '}{count(bet.contracts)} {bet.side?.toUpperCase()} held</span>
          </div>
          <div>
            {research ? sale ? <>
              <span>Simulated fill · {count(sale.quantity)} {sale.side} · Lowest bid {cents(sale.sellLimit)}</span>
              <p className="text-xs text-zinc-300">{count(sale.remaining)} remaining · {money(sale.proceeds)} net · {portfolioMoney(sale.fee)} fee</p>
              <p className="text-xs text-zinc-400">{cents(sale.avgSell)} avg · {agoLabel(sale.at,now)}</p>
            </> : <span>{action==='CLOSED' ? 'Closed' : 'No simulated fill'}</span> : sale ? <>
              <strong className="text-amber-200">SELL {count(sale.quantity)} {sale.side} at {cents(sale.sellLimit)} or higher</strong>
              <p className="text-xs text-zinc-300">{sale.remaining ? 'Keep '+count(sale.remaining)+' '+sale.side : 'Full exit'} · {money(sale.proceeds)} net · {portfolioMoney(sale.fee)} fee</p>
              <p className="text-xs text-zinc-400">{cents(sale.avgSell)} avg · {agoLabel(sale.at,now)}</p>
              {sale.quantity < target && <p className="text-xs text-amber-200">Bids cover {count(sale.quantity)} of {count(target)} targeted.</p>}
            </> : <strong className={action==='HOLD'?'text-sky-200':'text-zinc-300'}>{action==='HOLD' ? 'HOLD '+count(bet.contracts)+' '+bet.side?.toUpperCase() : action} · No order</strong>}
          </div>
          <div className="space-y-1 text-xs leading-relaxed text-zinc-300">
            <p>{research ? h.offset.type === 'blocked' && h.offset.reason : reason}{change != null && <> Modeled P&amp;L change at quoted bids <Result n={change}/>.</>}</p>
            {!research && sale && <p className="text-zinc-400">Instead, <strong className="text-zinc-200">BUY {count(sale.quantity)} {sale.opposite} at {cents(sale.buyLimit)} or lower</strong> only if Kalshi confirms the offset. Never do both.</p>}
            {policies[i] && <p className="text-sky-200">Astra reviewed this strategy at {policies[i]} · Size and limit updated locally.</p>}
          </div>
        </div>;
      })}
    </div>
    <details className="text-xs leading-relaxed text-zinc-400">
      <summary className="cursor-pointer font-medium text-sky-200">How to read the totals</summary>
      {!research && <p className="mt-2">Open the exact bracket. Select contracts, check open orders and enter the displayed quantity and limit. Confirm the remaining size and fees in Kalshi. If using the opposite side, verify available cash and that the preview reduces this position. Never round up. Refresh after any fill.</p>}
      <p className="mt-1">Cash back includes returned stake. P&amp;L covers the positions listed, including their realized results and paid fees once, with one winning bracket per verified city and day. It assumes normal $1 settlement and no other trades. The sell-limit estimate uses one fill per order at its minimum price. Actual fills and fees can change.</p>
      {!research && <p className="mt-1">Astra reviews the first eligible risk plan and changes between hold, partial and full exits, up to three automatic requests per Central day. Position sizes stay private. My Bets recalculates quantities, limit prices and scenarios from current bids. No new exposure is added.</p>}
    </details>
  </section>;
}
