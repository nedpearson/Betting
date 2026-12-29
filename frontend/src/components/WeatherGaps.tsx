import { weatherCityLabel } from '../marketPresentation';
import { pct, points } from '../oddsReasoning';
import { cityForTicker } from '../weatherOdds';
import { comparisonRows, type GapRow } from '../weatherBoard';
import type { Market } from '../types';

const clock = (iso:string) => new Date(iso).toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit',second:'2-digit'});
const modelYes = (row:GapRow) => row.lean === 'YES' ? row.chance : 1-row.chance;

function reason(row: GapRow) {
  const e = row.evidence;
  if ('holdsYes' in e) return e.method+' forecast. If the MinuteTemp high holds, the YES estimate is '+
    pct(e.holdsYes)+'. The forecast allows for later warming.';
  const baseline = e.publicYes;
  const adjustment = typeof baseline === 'number' && baseline >= 0 && baseline <= 1
    ? ' With MinuteTemp, YES moves '+points(modelYes(row)-baseline)+' from the public estimate of '+pct(baseline)+'.'
    : ' Public comparison unavailable.';
  if ('date' in e) return 'Forecast high '+e.forecast.toFixed(1)+'°F. '+(e.adjusted
    ? 'MinuteTemp history adjusted '+e.adjusted+(e.adjusted===1?' model.':' models.')+adjustment : 'Public forecast only.');
  return 'MinuteTemp high so far '+e.high.toFixed(1)+'°F. Forecast peak for the remaining hours '+e.forecast.toFixed(1)+'°F.'+adjustment;
}

export function WeatherGaps({rows, review, ahead = false}: {rows: GapRow[]; review?: (market:Market)=>void; ahead?:boolean}) {
  const groups = new Map<string, GapRow[]>();
  for (const row of comparisonRows(rows)) {
    const event = row.ticker.split('-').slice(0,2).join('-');
    const group = groups.get(event) ?? [];
    group.push(row);
    groups.set(event,group);
  }
  if (!groups.size) return null;
  const name = review ? (ahead ? 'Day-ahead' : 'MinuteTemp') : 'Astra-reviewed';
  return <section aria-label={name+' comparisons'} className="min-w-0 space-y-2">
    <div className="flex flex-wrap items-center justify-between gap-1">
      <h4 className="font-bold text-sky-200">{name} comparisons · Research only</h4>
      <p className="text-xs text-slate-300">{review ? 'Prices refresh every 15 seconds while visible.' : 'Fixed snapshots from this scan. Astra checked the public inputs.'}</p>
    </div>
    <div className="grid items-start gap-2 sm:grid-cols-[repeat(auto-fit,minmax(min(100%,16rem),1fr))]">
      {[...groups].map(([event,group]) => {
        const first = group[0], city = weatherCityLabel(first.ticker);
        const date = 'date' in first.evidence ? new Date(first.evidence.date+'T12:00Z').toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'UTC'}) : null;
        return <div key={event} className="min-w-0 rounded-xl border border-slate-700 bg-slate-950/30 px-3 pt-3 text-sm [overflow-wrap:anywhere]">
          <h5 className="font-semibold text-white">{city} · {cityForTicker(first.ticker)?.station}{date && ' · '+date}</h5>
          {group.length>1 && <p className="mt-1 text-xs text-amber-200">These brackets share one high. Their outcomes are linked.</p>}
          <ul className="divide-y divide-slate-700">
            {group.map(row => {
              const market = 'market' in row.evidence ? row.evidence.market : null;
              const yes = modelYes(row);
              return <li key={row.ticker} className="space-y-1.5 py-3">
                <strong className="text-white">{row.label}</strong>
                <p className="tabular-nums text-slate-100">Model YES {pct(yes)} · NO {pct(1-yes)}</p>
                <p className="text-xs leading-relaxed text-slate-300">{reason(row)}</p>
                <p className="text-xs text-slate-400">{row.observed && 'Observed '+clock(row.observed)+' · '}Quote checked {clock(row.quoted)}</p>
                {!market && <p className="text-xs text-slate-400">{row.ticker}</p>}
                {review && market && <button type="button" aria-label={'Review '+city+' '+row.label+' '+row.ticker}
                  className="min-h-11 w-full rounded-lg border border-slate-500 font-semibold text-white hover:bg-slate-800" onClick={()=>review(market)}>Review contract</button>}
              </li>;
            })}
          </ul>
        </div>;
      })}
    </div>
  </section>;
}
