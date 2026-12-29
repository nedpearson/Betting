import { pct } from '../oddsReasoning';
import { weatherCityLabel } from '../marketPresentation';
import { weatherEstimate, type GapRow, type WeatherEstimate } from '../weatherBoard';
import type { Market } from '../types';
import type { AstraWeatherReview } from './WeatherSweep';

export type WeatherHighlights = {
  leaders: GapRow[];
  ahead?: boolean;
  review: (market: Market) => void;
  astra?: AstraWeatherReview;
  openScans?: () => void;
};

const cents = (x: number) => Number((100*x).toFixed(2))+'¢';
export function WeatherDecision({value,source,label,high,why}: {
  value: WeatherEstimate; source:string; label:string; high?:number; why:string[];
}) {
  return <section aria-label="Weather decision" className="min-w-0 space-y-3">
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <strong className="text-2xl font-black text-slate-100">PASS</strong>
      <span className="text-xs text-slate-300">{source}{high != null ? ' high so far '+high.toFixed(1)+'°F' : ''} · Research only</span>
    </div>
    <p className="text-sm text-amber-200">This forecast has no verified advantage after costs. {value.pass}</p>
    <div className="grid min-w-0 gap-2 sm:grid-cols-2">
      {(['YES','NO'] as const).map(side => {
        const quote = side === 'YES' ? value.yes : value.no;
        return <div key={side} className="rounded-xl border border-slate-700 bg-slate-900/60 p-3 tabular-nums text-slate-200">
          <strong>Model {side} · {pct(quote.chance)}</strong>
          <p className="mt-1 text-xs">Break-even {pct(quote.cost)} for 1 contract</p>
          <p className="mt-1 text-xs text-slate-300">{cents(quote.ask)} ask + {cents(quote.cost-quote.ask-.005)} est. fee + 0.5¢ slippage = {cents(quote.cost)} total</p>
        </div>;
      })}
    </div>
    <div className="space-y-1 text-sm leading-relaxed text-slate-300">
      <h4 className="font-bold text-white">Forecast inputs · {label}</h4>
      {why.map(reason => <p key={reason}>{reason}</p>)}
    </div>
  </section>;
}

export function WeatherShortlist({highlights,ticker}: {highlights:WeatherHighlights; ticker:string}) {
  const {leaders,review} = highlights;
  return <section aria-label="Weather comparisons in bet details" className="space-y-2 border-t border-slate-700 pt-3">
    <h4 className="text-sm font-bold text-sky-200">{highlights.ahead ? 'Compare day-ahead brackets' : 'Compare MinuteTemp brackets'}</h4>
    {leaders.length ? <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-5">
      {leaders.map((g) => {
        if (!('market' in g.evidence)) return null;
        const market = g.evidence.market, active = ticker === g.ticker;
        return <button type="button" key={g.ticker} aria-current={active ? 'true' : undefined} onClick={()=>review(market)}
          className={'flex min-h-12 min-w-0 flex-wrap items-center justify-between gap-1 rounded-xl border p-2.5 text-left text-xs xl:block '+(active
            ? 'border-sky-300 bg-sky-400/15' : 'border-slate-700 bg-slate-950/50 hover:border-sky-300')}>
          <span className="block font-semibold text-white">{weatherCityLabel(g.ticker)} · {g.label}{'date' in g.evidence && ' · '+g.evidence.date}</span>
        </button>;
      })}
    </div> : <p className="text-xs text-slate-300">No {highlights.ahead?'day-ahead':'current MinuteTemp'} brackets meet the price and evidence checks.</p>}
    <p className="text-xs text-slate-400">Brackets for the same station and day share one outcome.</p>
  </section>;
}

export function AstraComparison({scan, ticker, station, now, openScans}: {
  scan?:AstraWeatherReview; ticker:string; station:string; now:number; openScans?:()=>void;
}) {
  const value = scan && scan.ticker === ticker && scan.station === station &&
    [scan.asOf,scan.reviewedAt,scan.quoteAt].every(t => now >= Date.parse(t) && now-Date.parse(t) < 90000)
    ? weatherEstimate(scan.yes,scan.yesBid,scan.yesAsk,Number((1-scan.yesBid).toFixed(4))) : null;
  if (!value || !scan) return openScans ? <div className="flex flex-wrap items-center justify-between gap-x-3 text-xs text-slate-300">
    <span>No current Astra review for this bracket. Live estimates refresh separately.</span>
    <button type="button" onClick={openScans} className="min-h-11 font-semibold text-sky-200 underline">Open Astra scan controls</button>
  </div> : null;
  return <section aria-label="Astra review for this contract" className="space-y-1 rounded-xl border border-violet-400/40 bg-violet-400/5 p-3 text-sm text-slate-200">
    <h4 className="font-bold text-violet-200">Astra-reviewed snapshot · {new Date(scan.asOf).toLocaleTimeString()} · {scan.method}</h4>
    <p>Research only · Model YES {pct(value.yes.chance)} · NO {pct(value.no.chance)}</p>
    <p className="text-xs">Astra checked the public forecast inputs. If the MinuteTemp high holds, the model estimates YES at {pct(scan.holdsYes)}. This check cannot confirm a trading advantage.</p>
    {scan.summary && <p className="text-xs">{scan.summary}</p>}
    {scan.challenge && <p className="text-xs text-amber-200">{scan.challenge}</p>}
  </section>;
}
