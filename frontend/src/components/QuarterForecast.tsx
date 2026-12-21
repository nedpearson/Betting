import { quarterForecast, quarterForecastStudy } from '../quarterForecast';
import type { QuickMarket } from '../quarterHighlights';

const pct = (p: number) => (100 * p).toFixed(2) + '%';
// The midpoint can fall halfway between two 0.01¢ ticks.
const marketPct = (p: number) => (100 * p).toFixed(3).replace(/0$/, '') + '%';
const range = (low: number, high: number) => (100 * low).toFixed(1) + '–' + (100 * high).toFixed(1) + '%';
const count = (n: number) => n.toLocaleString('en-US');
const score = (n: number) => n.toFixed(5);
const { holdout } = quarterForecastStudy;
const caution = (holdout.brier > holdout.marketBrier && holdout.logLoss > holdout.marketLogLoss
  ? 'The market midpoint scored better on both tests.' : 'The forecast uses market prices.') +
  ' No proven edge after costs.';

// Only the public estimate and aggregate study results belong in an Astra review.
export function quarterForecastEvidence(row: QuickMarket): string {
  const f = quarterForecast(row);
  if (!f) return '';
  return [
    'Market reference YES ' + marketPct(f.midpoint) + '. Research forecast using matches at ' + f.minutes +
      ' min to close. YES ' + pct(f.yes) + ', NO ' + pct(f.no) + ', YES sensitivity range ' + range(f.lower, f.upper) + '.',
    'Midpoint adjusted for historical errors among ' + f.count + ' matching ' + f.side +
      ' favorites across ' + f.days + ' days through ' + f.through + ' UTC.',
    'Weekly holdouts across ' + holdout.contracts + ' contracts. Forecast vs market Brier ' +
      score(holdout.brier) + ' vs ' + score(holdout.marketBrier) + ', log loss ' +
      score(holdout.logLoss) + ' vs ' + score(holdout.marketLogLoss) + '. Lower is better.',
    caution,
  ].join(' ');
}

export function QuarterForecast({ row }: { row: QuickMarket }) {
  const f = quarterForecast(row);
  if (!f) return null;
  return <section aria-label="15-minute research forecast" className="rounded-xl border border-zinc-700 bg-zinc-950/40 px-3 pt-3 text-xs leading-relaxed text-zinc-300">
    <h4 className="text-sm font-semibold text-white">Research forecast</h4>
    <table aria-label="Win probabilities" className="my-2 w-full text-right tabular-nums sm:text-sm">
      <thead className="text-zinc-400"><tr>
        <th scope="col" className="text-left">Win chance</th><th scope="col">YES</th><th scope="col">NO</th>
      </tr></thead>
      <tbody>
        <tr className="border-t border-zinc-800 font-semibold text-white">
          <th scope="row" className="py-1 text-left">Midpoint</th><td>{marketPct(f.midpoint)}</td><td>{marketPct(1 - f.midpoint)}</td>
        </tr>
        <tr>
          <th scope="row" className="text-left font-normal">Estimate</th><td>{pct(f.yes)}</td><td>{pct(f.no)}</td>
        </tr>
        <tr>
          <th scope="row" className="text-left font-normal">Range</th>
          <td>{range(f.lower, f.upper)}</td><td>{range(1 - f.upper, 1 - f.lower)}</td>
        </tr>
      </tbody>
    </table>
    <p>Ranges reflect uncertainty across {count(f.count)} matches on {f.days} days at {f.minutes} min to close.</p>
    <p className="font-medium text-amber-200">{caution}</p>
    <details>
      <summary className="min-h-11 cursor-pointer py-3 font-medium text-cyan-200">Method and held-out scores</summary>
      <div className="space-y-2 pb-3">
        <p>From {quarterForecastStudy.from} through {f.through} UTC, {f.side} favorites won {count(f.wins)} of {count(f.count)} matches
          {' '}for this asset, minute remaining and 10-point price band. The estimate adjusts the midpoint by {pct(f.count / (f.count + 200))} of the average historical error.</p>
        <p>The sensitivity range uses the larger uncertainty estimate from grouping errors by day or smoothing the win rate.</p>
        <p>Weekly tests used only earlier settlements. Across all assets and minutes, {count(holdout.n)} observations
          {' '}covered {count(holdout.contracts)} distinct contracts over {holdout.days} days. Lower scores are better.</p>
        <table aria-label="Held-out scores" className="w-full text-right tabular-nums">
          <thead className="text-zinc-400"><tr>
            <th scope="col" className="text-left">Score</th><th scope="col">Forecast</th><th scope="col">Market</th>
          </tr></thead>
          <tbody>
            <tr><th scope="row" className="text-left font-normal">Brier</th><td>{score(holdout.brier)}</td><td>{score(holdout.marketBrier)}</td></tr>
            <tr><th scope="row" className="text-left font-normal">Log loss</th><td>{score(holdout.logLoss)}</td><td>{score(holdout.marketLogLoss)}</td></tr>
          </tbody>
        </table>
        <p>Resampling three-day blocks gives these 95% ranges for forecast minus market scores.
          {' '}Brier {holdout.brierDelta95.map(score).join(' to ')} · Log loss {holdout.logLossDelta95.map(score).join(' to ')}.</p>
      </div>
    </details>
  </section>;
}
