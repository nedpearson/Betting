import { pct, points } from '../oddsReasoning';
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
export const signedNet = (x: number) => (x > 0 ? '+' : x < 0 ? '−' : '')+cents(Math.abs(x));
const sideColor = (side:string) => side === 'YES' ? 'text-teal-200' : 'text-orange-200';

export function WeatherDecision({value,source,label,high,rank,why}: {
  value: WeatherEstimate; source:string; label:string; high?:number; rank:number; why:string[];
}) {
  const {lean, chance, net, pass} = value;
  return <section aria-label="Weather decision" className="min-w-0 space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <strong className={'text-2xl font-black '+(pass ? 'text-zinc-200' : sideColor(lean))}>
          {pass ? 'PASS' : 'Lean '+lean}</strong>
        {!pass && rank > 0 && <span className="rounded-full bg-sky-300 px-2.5 py-1 text-xs font-bold text-slate-950">#{rank} · Top 5</span>}
        <span className="text-xs text-slate-300">{source}{high != null ? ' high so far '+high.toFixed(1)+'°F' : ''} · Research only</span>
      </div>
      <span className="text-xs text-slate-300">Estimated edge after fees and 0.5¢ slippage · 1 contract</span>
    </div>
    <div className="grid min-w-0 gap-2 sm:grid-cols-2">
      {(['YES','NO'] as const).map(side => {
        const quote = side === 'YES' ? value.yes : value.no;
        const active = !pass && lean === side;
        return <div key={side} className={'rounded-xl border p-3 tabular-nums '+(active
          ? side === 'YES' ? 'border-teal-300/60 bg-teal-300/10' : 'border-orange-300/60 bg-orange-300/10'
          : 'border-slate-700 bg-slate-900/60')}>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <strong className={active ? sideColor(side) : 'text-slate-200'}>{side} · {pct(quote.chance)}</strong>
            <strong className={'text-xl '+(active ? 'text-white' : 'text-slate-300')}>{signedNet(quote.net)} net</strong>
          </div>
          <p className="mt-1 text-xs text-slate-300">{cents(quote.ask)} ask + {cents(quote.cost-quote.ask-.005)} est. fee + 0.5¢ slippage = {cents(quote.cost)} total</p>
        </div>;
      })}
    </div>
    <div className="space-y-1 text-sm leading-relaxed text-slate-300">
      <h4 className="font-bold text-white">{pass ? 'Why pass' : 'Why '+lean}</h4>
      {pass && <p className="text-amber-200">{pass}</p>}
      <p>The model estimates {pct(chance)} for the high to finish {lean === 'YES' ? 'in' : 'outside'} the {label} bracket.
        {' '}{lean} needs {pct(value.cost)} to break even after estimated costs ({points(net)}).</p>
      {!pass && chance <= .5 && <p className="text-amber-200">The price drives this lean. The model gives it at most a 50% chance of winning.</p>}
      {why.map(reason => <p key={reason}>{reason}</p>)}
    </div>
  </section>;
}

export function WeatherShortlist({highlights,ticker}: {highlights:WeatherHighlights; ticker:string}) {
  const {leaders,review} = highlights;
  return <section aria-label="Top 5 in bet details" className="space-y-2 border-t border-slate-700 pt-3">
    <h4 className="text-sm font-bold text-sky-200">{highlights.ahead ? 'Top 5 day-ahead gaps' : 'Top 5 MinuteTemp gaps · Live'}</h4>
    {leaders.length ? <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-5">
      {leaders.map((g,i) => {
        if (!('market' in g.evidence)) return null;
        const market = g.evidence.market, active = ticker === g.ticker;
        return <button type="button" key={g.ticker} aria-current={active ? 'true' : undefined} onClick={()=>review(market)}
          className={'flex min-h-12 min-w-0 flex-wrap items-center justify-between gap-1 rounded-xl border p-2.5 text-left text-xs xl:block '+(active
            ? 'border-sky-300 bg-sky-400/15' : 'border-slate-700 bg-slate-950/50 hover:border-sky-300')}>
          <span className="block font-semibold text-white">#{i+1} {weatherCityLabel(g.ticker)} · {g.label}{'date' in g.evidence && ' · '+g.evidence.date}</span>
          <span className="block tabular-nums xl:mt-1"><b className={sideColor(g.lean)}>{g.lean}</b> · {signedNet(g.net)} net</span>
        </button>;
      })}
    </div> : <p className="text-xs text-slate-300">No {highlights.ahead?'day-ahead':'current MinuteTemp'} brackets meet the price and evidence checks.</p>}
    <p className="text-xs text-slate-400">Ranked by estimated net edge of at least 3¢. Brackets for the same station and day share one outcome.</p>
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
    <p>{value.pass ? 'PASS · ' : 'Lean '}{value.lean} · {pct(value.chance)} at {cents(value.ask)} ask · {signedNet(value.net)} net after estimated fees and slippage. {value.pass}</p>
    <p className="text-xs">Astra checked the public forecast. The model combined it with MinuteTemp’s high and the prices at scan time. If the high holds, the estimate for {value.lean} is {pct(value.lean==='YES' ? scan.holdsYes : 1-scan.holdsYes)}.</p>
    {scan.summary && <p className="text-xs">{scan.summary}</p>}
    {scan.challenge && <p className="text-xs text-amber-200">{scan.challenge}</p>}
  </section>;
}
