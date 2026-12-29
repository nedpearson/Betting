import { weatherCityLabel } from '../marketPresentation';
import { pct, points } from '../oddsReasoning';
import { cityForTicker } from '../weatherOdds';
import { topGaps, type GapRow } from '../weatherBoard';
import type { Market } from '../types';

const cents = (x:number) => Number((100*x).toFixed(2))+'¢';
const clock = (iso:string) => new Date(iso).toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit',second:'2-digit'});

function reason(row: GapRow) {
  const e = row.evidence;
  const chance = (yes:number) => row.lean === 'YES' ? yes : 1-yes;
  if ('holdsYes' in e) return e.method+' forecast. If the MinuteTemp high holds, the '+row.lean+
    ' estimate is '+pct(chance(e.holdsYes))+'. The forecast allows for later warming.';
  const baseline = e.publicYes;
  const adjustment = typeof baseline === 'number' && baseline >= 0 && baseline <= 1
    ? ' With MinuteTemp, '+row.lean+' moves '+points(row.chance-chance(baseline))+' from the public estimate of '+pct(chance(baseline))+'.'
    : ' Public comparison unavailable.';
  if ('date' in e) return 'Forecast high '+e.forecast.toFixed(1)+'°F. '+(e.adjusted
    ? 'MinuteTemp history adjusted '+e.adjusted+(e.adjusted===1?' model.':' models.')+adjustment : 'Public forecast only.');
  return 'MinuteTemp high so far '+e.high.toFixed(1)+'°F. Forecast peak for the remaining hours '+e.forecast.toFixed(1)+'°F.'+adjustment;
}

export function WeatherGaps({rows, review, ahead = false}: {rows: GapRow[]; review?: (market:Market)=>void; ahead?:boolean}) {
  const leaders = topGaps(rows);
  if (!leaders.length) return null;
  const events = leaders.map(r => r.ticker.split('-').slice(0,2).join('-'));
  const name = ahead ? 'day-ahead' : 'MinuteTemp';
  return <section aria-label={review ? 'Top '+name+' gaps' : 'Astra-reviewed gaps'} className="min-w-0 space-y-2">
    <div className="flex flex-wrap items-center justify-between gap-1">
      <h4 className="font-bold text-sky-200">Top 5 {review ? name : 'Astra-reviewed'} gaps · Research only</h4>
      <p className="text-xs text-slate-300">{review ? 'Prices refresh every 15 seconds while visible.' : 'Fixed snapshots from this scan. Astra checked the public inputs.'}</p>
    </div>
    <ol className="grid gap-2 sm:grid-cols-[repeat(auto-fit,minmax(min(100%,13rem),1fr))]">
      {leaders.map((row,i) => {
        const city = weatherCityLabel(row.ticker);
        const market = 'market' in row.evidence ? row.evidence.market : null;
        const date = 'date' in row.evidence ? new Date(row.evidence.date+'T12:00Z').toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'UTC'}) : null;
        const yes = row.lean==='YES';
        return <li key={row.ticker} className={'flex min-w-0 flex-col gap-2 rounded-xl border p-3 text-sm [overflow-wrap:anywhere] '+(yes
          ? 'border-teal-300/50 bg-teal-400/5' : 'border-orange-300/50 bg-orange-400/5')}>
          <div className="flex items-center gap-2 font-semibold text-white">
            <span className="shrink-0 whitespace-nowrap rounded-md bg-slate-100 px-1.5 py-1 text-xs font-black text-slate-950">#{i+1}</span>
            <div>
              <p className="text-xs text-slate-300">{city}{date && <span className="whitespace-nowrap"> · {date}</span>}</p>
              <p className="text-base">{row.label}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-1">
            <strong className={'rounded-md px-2 py-1 text-slate-950 '+(yes?'bg-teal-300':'bg-orange-300')}>Lean {row.lean}</strong>
            <strong className="text-xl tabular-nums text-white">+{cents(row.net)} net</strong>
          </div>
          <p className="text-xs tabular-nums text-slate-100">{pct(row.chance)} model chance for {row.lean} vs {cents(row.ask)} ask + {cents(row.cost-row.ask)} estimated costs.</p>
          <p className="text-xs leading-relaxed text-slate-300">{reason(row)}</p>
          <p className="mt-auto text-xs text-slate-400">{cityForTicker(row.ticker)?.station}{row.observed && ' · Observed '+clock(row.observed)} · Quote checked {clock(row.quoted)}</p>
          {!market && <p className="text-xs text-slate-400">{row.ticker}</p>}
          {review && market && <button type="button" aria-label={'Review '+city+' '+row.label+' '+row.ticker}
            className="min-h-11 rounded-lg border border-slate-500 font-semibold text-white hover:bg-slate-800" onClick={()=>review(market)}>Review contract</button>}
        </li>;
      })}
    </ol>
    <p className="text-xs leading-relaxed text-slate-300">Ranked by the model’s probability for the chosen side, then estimated value after fees and slippage. Each lean needs the model to favor that side and at least 3¢ net. YES means inside the bracket. NO means outside.
      {new Set(events).size < leaders.length && <span className="text-amber-200"> Same-city brackets share one high. Their outcomes are linked.</span>}</p>
  </section>;
}
