import { WeatherGaps } from './WeatherGaps';
import { CloudSun } from 'lucide-react';
import { pct, points } from '../oddsReasoning';
import { weatherCityLabel } from '../marketPresentation';
import { weatherLeaders, type WeatherItem, type WeatherLine } from '../weatherBoard';
import type { Market } from '../types';

type Review = (market: Market) => void;

function Comparison({line, review}: {line: WeatherLine; review: Review}) {
  const city = weatherCityLabel(line.market.ticker);
  const date = new Date(line.date+'T12:00:00Z').toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
  const verified = line.kind === 'pick';
  return <div className={`flex min-w-0 flex-col gap-2 rounded-xl border p-3 text-sm md:grid md:grid-cols-[minmax(0,1fr)_minmax(18rem,1.2fr)_auto] md:items-center md:gap-x-6 ${verified ? 'border-emerald-400/60 bg-emerald-400/5' : 'border-sky-400/25 bg-sky-400/5'}`}>
    <div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <strong className="text-white">{city} · {line.label}</strong>
      <span className="text-xs text-slate-300">{date}</span>
      </div>
      {!verified && <p className="mt-1 text-xs text-slate-400">{line.minuteTemp ? 'MinuteTemp high + forecast' : line.today ? 'Station high + forecast' : 'Day-ahead forecast'}</p>}
    </div>
    {verified ? <div className="grid gap-1">
      <strong className="text-emerald-300">{line.side} at {Number((line.ask*100).toFixed(2))}¢ · {pct(line.chance)} estimated win chance</strong>
      <span>+{Number((line.net*100).toFixed(2))}¢ estimated after costs</span>
    </div> :
      <dl className="grid grid-cols-3 gap-1 text-xs text-slate-300">
        <div><dt>Model YES</dt><dd className="text-base font-semibold tabular-nums text-white">{pct(line.model)}</dd></div>
        <div><dt>Kalshi YES</dt><dd className="text-base font-semibold tabular-nums text-white">{pct(line.midpoint)}</dd></div>
        <div><dt>Difference</dt><dd className="text-base font-semibold tabular-nums text-sky-200">{points(line.model-line.midpoint)}</dd></div>
      </dl>}
    <button type="button" aria-label={`Review ${city} ${line.label} for ${date}`} onClick={() => review(line.market)}
      className="min-h-11 rounded-lg border border-slate-600 px-3 text-sm font-semibold text-white hover:bg-slate-800">{verified ? 'Review pick' : 'Review comparison'}</button>
  </div>;
}

export function WeatherPicks({items, review, stations}: {items: WeatherItem[]; review: Review; stations: {event:string; status:string}[]}) {
  const owner = stations.length > 0;
  if (!items.length && !owner) return null;
  const gaps = items.flatMap(i => i.gap ? [i.gap] : []);
  const { picks, watch } = weatherLeaders(items);
  const count = (status: WeatherItem['status']) => items.filter(i => i.status === status).length;
  const waiting = count('waiting'), conflict = count('conflict'), missing = count('missing');
  const held = [...new Set(items.flatMap(i => i.held ? [i.held] : []))];
  const stats = [count('checked')+' comparable', conflict && conflict+' with conflicting data',
    missing && missing+' missing a usable estimate or price', waiting && waiting+' loading'].filter(Boolean);
  return <section aria-label="Weather picks" className="space-y-3 rounded-2xl border border-slate-700 bg-[#10171a] p-4 text-slate-200 sm:p-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="flex items-center gap-2 text-lg font-semibold text-white"><CloudSun className="h-5 w-5 text-sky-300"/>Weather picks</h3>
      <p className="text-xs text-slate-400">{items.length} open daily high {items.length === 1 ? 'contract' : 'contracts'}</p>
    </div>
    {picks.length ? <>
      <strong className="block text-sm text-emerald-300">Verified picks · {picks.length}</strong>
      <div className="grid gap-2">{picks.slice(0,3).map(line =>
        <Comparison key={line.market.ticker} line={line} review={review}/>)}</div>
    </> : <div className="text-sm">
      <strong className="text-white">{items.length && waiting === items.length ? 'Checking weather and prices…' : 'No verified weather picks'}</strong>
      <p className="mt-1 text-slate-300">The live weather model still needs validation against settled contracts.</p>
    </div>}
    {owner && <p className="text-xs leading-relaxed text-slate-300">MinuteTemp today · {stations.map(s => weatherCityLabel(s.event)+' '+s.status).join(' · ')}</p>}
    <WeatherGaps rows={gaps} review={review}/>
    {owner && !gaps.length && <p className="text-sm text-sky-200">No qualifying MinuteTemp gap yet. Prices refresh every 15 seconds while this view is open.</p>}
    {watch.length > 0 && <>
      <div>
        <h4 className="font-semibold text-sky-200">Other forecasts · Research only</h4>
        <p className="mt-1 text-xs leading-relaxed text-slate-300">One per city, today first. Compare the model’s YES estimate with the Kalshi midpoint before costs.</p>
      </div>
      <div className="grid gap-2">{watch.map(line =>
        <Comparison key={line.market.ticker} line={line} review={review}/>)}</div>
    </>}
    {held.length > 0 && <p className="text-xs leading-relaxed text-amber-200">On hold for conflicting data · {held.join(' · ')}</p>}
    <p className="text-xs leading-relaxed text-slate-400">{stats.join(' · ')}</p>
    {!picks.length && (!items.length || waiting !== items.length) && <details className="text-xs text-slate-300">
      <summary className="cursor-pointer py-2 font-medium text-sky-200">{gaps.length || watch.length ? 'How the gaps are ranked' : 'Why the list is empty'}</summary>
      <p className="mt-1 leading-relaxed">We compare YES and NO separately, subtracting the ask, a one-contract fee allowance and 0.5¢ for slippage from the estimated chance of a $1 payout. Only current MinuteTemp station readings with verified settlement terms enter the top five. Each comparison requires all six brackets and matching prices. To appear here, the spread must be at most 3¢ and the model must differ from the price by at least 3¢ after a fee allowance and 0.5¢ slippage. We skip bets against a 90% favorite. Conflicting highs or a sharp disagreement can hold an entire city’s day for review.</p>
    </details>}
  </section>;
}
