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
  return 'MinuteTemp high so far '+e.high.toFixed(1)+'°F. Forecast peak for the remaining hours '+e.forecast.toFixed(1)+'°F.'+adjustment;
}

export function WeatherGaps({rows, review}: {rows: GapRow[]; review?: (market:Market)=>void}) {
  const leaders = topGaps(rows);
  if (!leaders.length) return null;
  const events = leaders.map(r => r.ticker.split('-').slice(0,2).join('-'));
  return <section aria-label={review ? 'Top MinuteTemp gaps' : 'Astra-reviewed gaps'} className="min-w-0 space-y-2">
    <h4 className="font-bold text-sky-200">{review ? 'Top 5 MinuteTemp gaps' : 'Top 5 Astra-reviewed gaps'} · Research only</h4>
    <p className="text-xs leading-relaxed text-slate-300">
      {review ? 'Live model, refreshed every 15 seconds while visible.' : 'Fixed snapshots from this scan. Astra checked the public inputs.'}
      {' '}YES means the high lands in the bracket. NO means it finishes outside it. Ranked by estimated value after costs, with a 3¢ minimum.
    </p>
    {new Set(events).size < leaders.length && <p className="text-xs text-amber-200">Brackets in the same city depend on one high. Their outcomes are linked.</p>}
    <ol className="space-y-2">
      {leaders.map((row,i) => {
        const city = weatherCityLabel(row.ticker);
        const market = 'market' in row.evidence ? row.evidence.market : null;
        return <li key={row.ticker} className="grid min-w-0 gap-2 rounded-xl border border-sky-400/25 bg-sky-400/5 p-3 text-sm sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
          <div className="min-w-0 space-y-1.5 [overflow-wrap:anywhere]">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-semibold text-white">
              <span className="text-slate-400">#{i+1}</span>
              <span>{city} · {row.label}</span>
              <strong className={row.lean === 'YES' ? 'text-teal-200' : 'text-orange-200'}>Lean {row.lean}</strong>
              <span className="tabular-nums text-sky-200">+{cents(row.net)} net</span>
            </div>
            <p className="text-xs tabular-nums text-slate-100">{pct(row.chance)} model chance for {row.lean} vs {cents(row.ask)} ask + {cents(row.cost-row.ask)} estimated costs.</p>
            <p className="text-xs leading-relaxed text-slate-300">{reason(row)}</p>
            <p className="text-xs text-slate-400">{cityForTicker(row.ticker)?.station} · Observed {clock(row.observed)} · Quote checked {clock(row.quoted)}</p>
            {!market && <p className="text-xs text-slate-400">{row.ticker}</p>}
          </div>
          {review && market && <button type="button" aria-label={'Review '+city+' '+row.label+' '+row.ticker}
            className="min-h-11 rounded-lg border border-slate-600 px-3 font-semibold text-white hover:bg-slate-800" onClick={()=>review(market)}>Review contract</button>}
        </li>;
      })}
    </ol>
  </section>;
}
