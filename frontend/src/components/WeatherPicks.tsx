import { WeatherPerformance } from './WeatherPerformance';
import { WeatherGaps } from './WeatherGaps';
import { CloudSun } from 'lucide-react';
import { pct, points } from '../oddsReasoning';
import { weatherCityLabel } from '../marketPresentation';
import { agoLabel, type MinuteStation } from '../weatherOddsStore';
import { weatherLeaders, type WeatherItem, type WeatherLine, type WeatherWindow, type GapRow } from '../weatherBoard';
import type { Market } from '../types';

type Review = (market: Market) => void;
type StationCheck = {
  event:string; status:string; code:string; day:string;
  reading:MinuteStation | null;
};

function StationReadings({stations}: {stations: StationCheck[]}) {
  const reporting = stations.filter(s=>s.reading).length;
  return <section aria-label="MinuteTemp station readings" className="space-y-2 text-xs">
    <h4 className="font-semibold text-slate-300">MinuteTemp · {reporting} of {stations.length} stations reporting</h4>
    <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
      {stations.map(({event,code,day,reading,status})=>{
        const label = weatherCityLabel(event)+' · '+code;
        const date = new Date(day+'T12:00:00Z').toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
        return <div key={event} role="group" aria-label={label} className="min-w-0 space-y-1 rounded-lg bg-slate-950/60 p-2.5 tabular-nums">
          <strong className="text-slate-100">{label}</strong>
          {reading ? <p className="flex flex-wrap gap-x-3 gap-y-0.5">
            <span>Now <b className="text-teal-200">{reading.temperature_f.toFixed(1)}°F</b></span>
            <span>High <b className="text-white">{reading.high_f === null ? 'unavailable' : reading.high_f.toFixed(1)+'°F'}</b></span>
          </p> : <p className="text-slate-400">{status==='checking'?'Checking…':'No fresh reading'}</p>}
          <p className="text-slate-400"><time dateTime={day}>{date}</time>
            {reading && <> · <time dateTime={reading.time}>{agoLabel(Date.parse(reading.time))}</time></>}</p>
          {status==='conflict' && <p className="text-amber-200">Conflicting data · on hold</p>}
        </div>;
      })}
    </div>
  </section>;
}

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

export function WeatherPicks({items, review, stations, horizon, onHorizon, boards}: {
  items: WeatherItem[]; review: Review; stations: StationCheck[];
  boards: Record<WeatherWindow, GapRow[]>; horizon: WeatherWindow; onHorizon: (next:WeatherWindow)=>void;
}) {
  const owner = stations.length > 0;
  if (!items.length && !owner) return null;
  const gaps = boards[horizon], ahead = horizon === 'ahead';
  const { picks, watch } = weatherLeaders(items);
  const count = (status: WeatherItem['status']) => items.filter(i => i.status === status).length;
  const waiting = count('waiting'), conflict = count('conflict'), missing = count('missing');
  const held = [...new Set(items.flatMap(i => i.held ? [i.held] : []))];
  const stats = [count('checked')+' comparable', conflict && conflict+' with conflicting data',
    missing && missing+' missing a usable estimate or price', waiting && waiting+' loading'].filter(Boolean);
  return <section aria-label="Weather picks" className="space-y-3 rounded-2xl border border-slate-700 bg-[#10171a] p-4 text-slate-200 sm:p-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="flex items-center gap-2 text-lg font-semibold text-white"><CloudSun className="h-5 w-5 text-sky-300"/>Temperature gaps</h3>
      <div role="group" aria-label="Temperature forecast window" className="flex flex-wrap gap-1 rounded-xl bg-slate-950/70 p-1">
        {(['live','ahead'] as const).map(key=><button type="button" key={key} aria-pressed={horizon===key}
          className={'min-h-11 rounded-lg px-2 text-xs font-bold sm:px-4 sm:text-sm '+(horizon===key
            ? 'bg-sky-200 text-slate-950' : 'text-slate-300 hover:bg-slate-800')}
          onClick={()=>onHorizon(key)}>{key==='live'?'MinuteTemp today':'Day-ahead'} · {boards[key].length} {boards[key].length===1?'gap':'gaps'}</button>)}
      </div>
    </div>
    {!picks.length && <div className="rounded-lg border border-amber-300/30 bg-amber-300/5 p-3 text-sm text-amber-100">
      <strong>PASS · Research only</strong>
      <p>No weather model here has demonstrated a reliable advantage after costs. A large gap can mean the forecast is wrong.</p>
    </div>}
    {owner && <WeatherPerformance/>}
    {owner && <StationReadings stations={stations}/>}
    <WeatherGaps rows={gaps} review={review} ahead={ahead}/>
    {!gaps.length && <p className="text-sm text-sky-200">{waiting && !count('checked') ? 'Checking forecasts and prices…'
      : ahead ? 'No day-ahead gap meets the price and forecast checks.' : 'No qualifying MinuteTemp gap yet.'}
      {' '}{boards[ahead?'live':'ahead'].length ? 'Switch to '+(ahead?'MinuteTemp today':'Day-ahead')+' to see current gaps.' : 'Prices refresh every 15 seconds while visible.'}</p>}
    {held.length > 0 && <p className="text-xs leading-relaxed text-amber-200">On hold for conflicting data · {held.join(' · ')}</p>}
    {picks.length > 0 && <>
      <strong className="block text-sm text-emerald-300">Verified picks · {picks.length}</strong>
      <div className="grid gap-2">{picks.slice(0,3).map(line =>
        <Comparison key={line.market.ticker} line={line} review={review}/>)}</div>
    </>}
    <details className="text-xs text-slate-300">
      <summary className="cursor-pointer py-2 font-medium text-sky-200">{items.length} open daily high {items.length === 1 ? 'contract' : 'contracts'} · Coverage and comparison rules</summary>
      <div className="mt-2 space-y-2 leading-relaxed">
        <p>{stats.join(' · ')}</p>
        <p>Today’s gaps require a current MinuteTemp high. Day-ahead uses forecast peaks. {owner && 'At the four stations above, day-ahead gaps also require MinuteTemp error history. '}Each comparison requires six matching brackets and fresh prices. We subtract the quoted ask, an estimated one-contract fee rounded up to the cent and 0.5¢ for slippage. We require at least 3¢ net, a spread no wider than 3¢ and no position against a 90% favorite.</p>
        {!picks.length && <p className="text-xs text-slate-400">{items.length && waiting === items.length ? 'Checking weather and prices…' : 'No verified weather picks. Forecasts still need validation against settled contracts.'}</p>}
        {owner && <p className="text-xs leading-relaxed text-slate-300">Contract checks · {stations.map(s => weatherCityLabel(s.event)+' '+s.status).join(' · ')}</p>}
        {watch.length > 0 && <>
          <div>
            <h4 className="font-semibold text-sky-200">Other forecasts · Research only</h4>
            <p className="mt-1 text-xs leading-relaxed text-slate-300">One per city, today first. Compare the model’s YES estimate with the Kalshi midpoint before costs.</p>
          </div>
          <div className="grid gap-2">{watch.map(line =>
            <Comparison key={line.market.ticker} line={line} review={review}/>)}</div>
        </>}
      </div>
    </details>
  </section>;
}
