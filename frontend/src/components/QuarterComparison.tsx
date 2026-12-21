import { comparable } from '../quarterHistory';
import type { QuickMarket } from '../quarterHighlights';

const pct = (value: number) => Number((value * 100).toFixed(3)) + '%';
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 4 });
const limits = 'No historical depth. Fills are uncertain. No edge proven.';

// Share only the displayed, public aggregate with Astra. Never serialize a market,
// candidate, account, or the underlying historical records into the review.
export function quarterSummary(row: QuickMarket) {
  const h = comparable(row);
  if (!h) {
    const reason = row.seconds <= 30 ? 'Final 30 seconds excluded.'
      : row.seconds > 840 ? 'Waiting for the first completed minute.'
      : row.spread > 3 ? 'Spread exceeds 3¢.'
      : !row.favorite ? 'Neither side has a bid above 50¢.'
      : 'Matching history is missing or out of date.';
    return { evidence: 'No historical comparison. ' + reason };
  }
  const title = row.series.slice(2, -3) + ' · ' + h.side + ' favorite';
  const midpoint = pct(h.reference), ask = Number((h.ask * 100).toFixed(2)) + '¢', threshold = pct(h.breakEven);
  const filter = h.minutes + ' min left · ' + pct(h.low) + ' to <' + pct(h.high) + ' midpoint';
  const sample = h.count
    ? h.wins + '/' + h.count + ' wins (' + (100 * h.wins / h.count).toFixed(1) + '%) · ' +
      (h.netUsd == null ? 'Paper net unavailable' : money.format(h.netUsd) + ' paper net')
    : 'No matching historical events.';
  const gap = h.count >= 30 && h.days >= 10
    ? 'Past win rate was ' + Math.abs(100 * (h.wins / h.count - h.breakEven)).toFixed(1) + ' percentage points ' + (h.wins / h.count < h.breakEven ? 'below' : 'above') + ' this break-even rate.'
    : '';
  const period = h.from + ' to ' + h.through + ' UTC · ' + h.days + ' observed days';
  const caution = (h.count && (h.count < 30 || h.days < 10) ? 'Small sample. ' : '') + limits;
  const fee = Math.round((h.breakEven - h.ask - 0.005) * 100);
  const costNote = 'Break-even win rate includes a ' + fee + '¢ estimated fee and 0.5¢ slippage per contract.' +
    (h.breakEven > 1 ? ' Even a win would cost more than the payout.' : '');
  const evidence = [
    title, 'Current midpoint ' + midpoint + ', ask ' + ask + ', break-even ' + threshold + '.',
    costNote, 'Prior favorites in the same series and side. One contract per qualifying event.',
    filter, period, sample, gap, caution,
  ].join(' ');
  return { title, midpoint, ask, threshold, filter, sample, gap, period, costNote, caution, evidence };
}

export function QuarterComparison({ summary }: { summary: ReturnType<typeof quarterSummary> }) {
  return <section aria-label="Favorite price and history" className="rounded-xl border border-zinc-700 bg-zinc-950/40 p-3 text-xs leading-relaxed text-zinc-300">
    {!summary.title ? <p>{summary.evidence}</p> : <>
      <h4 className="text-sm font-semibold text-white">{summary.title}</h4>
      <dl className="my-2 grid grid-cols-3 gap-1 tabular-nums">
        {[['Midpoint', summary.midpoint], ['Ask', summary.ask], ['Break-even', summary.threshold]].map(([label, value]) =>
          <div key={label}><dt>{label}</dt><dd className="text-base font-semibold text-white">{value}</dd></div>)}
      </dl>
      <p>{summary.costNote}</p>
      <div className="mt-2 border-t border-zinc-800 pt-2">
        <p>Past matches · {summary.filter}</p>
        <p className="my-1 text-sm font-semibold tabular-nums text-white">{summary.sample}</p>
        {summary.gap && <p>{summary.gap}</p>}
        <p>{summary.period}</p>
        <p>One contract per qualifying event. {summary.caution}</p>
      </div>
    </>}
  </section>;
}
