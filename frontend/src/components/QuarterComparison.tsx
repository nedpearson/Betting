import { comparable, priceHurdles } from '../quarterHistory';
import type { QuickMarket } from '../quarterHighlights';

const pct = (value: number) => Number((value * 100).toFixed(3)) + '%';
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 4 });
const limits = 'No historical depth. Fills are uncertain. No edge proven.';
const requirement = 'The last column shows the minimum independent win probability for 3¢ expected profit per contract.';

function priceSummary(row: QuickMarket) {
  const pair = priceHurdles(row);
  if (!pair) return null;
  const rows = (['YES', 'NO'] as const).map(side => {
    const { ask, breakEven, required } = pair[side];
    return { side, ask: Number((ask * 100).toFixed(2)) + '¢',
      breakEven: breakEven > 1 ? 'Impossible' : pct(breakEven),
      required: required === null ? 'Impossible' : pct(required) };
  });
  const fees = pair.YES.feeCents === pair.NO.feeCents ? pair.YES.feeCents + '¢ either side'
    : 'YES ' + pair.YES.feeCents + '¢, NO ' + pair.NO.feeCents + '¢';
  const costNote = 'Both rates include 0.5¢ slippage and an estimated fee rounded up (' + fees + ').';
  const evidence = rows.map(p => p.side + ' ask ' + p.ask + ', break-even ' + p.breakEven +
    ', minimum independent win probability for 3¢ expected net ' + p.required + '.').join(' ') +
    ' ' + costNote + ' No independent forecast supplied.';
  return { rows, costNote, evidence };
}

// Share only the displayed, public aggregate with Astra. Never serialize a market,
// candidate, account, or the underlying historical records into the review.
export function quarterSummary(row: QuickMarket) {
  const prices = priceSummary(row);
  const h = comparable(row);
  if (!h) {
    const reason = row.seconds <= 30 ? 'Final 30 seconds excluded.'
      : row.spread > 3 ? 'Spread exceeds 3¢.'
      : !prices ? 'Valid paired prices unavailable.'
      : row.seconds > 840 ? 'Waiting for the first completed minute.'
      : !row.favorite ? 'Neither side has a bid above 50¢.'
      : 'Matching history is missing or out of date.';
    const message = 'No historical comparison. ' + reason;
    return { prices, message, evidence: prices ? prices.evidence + ' ' + message : message };
  }
  const title = row.series.slice(2, -3) + ' · ' + h.side + ' favorite';
  const midpoint = pct(h.reference);
  const filter = h.minutes + ' min left · ' + pct(h.low) + ' to <' + pct(h.high) + ' midpoint';
  const sample = h.count
    ? h.wins + '/' + h.count + ' wins (' + (100 * h.wins / h.count).toFixed(1) + '%) · ' +
      (h.netUsd == null ? 'Paper net unavailable' : money.format(h.netUsd) + ' paper net')
    : 'No matching historical events.';
  const gap = h.breakEven <= 1 && h.count >= 30 && h.days >= 10
    ? 'Past win rate was ' + Math.abs(100 * (h.wins / h.count - h.breakEven)).toFixed(1) + ' percentage points ' + (h.wins / h.count < h.breakEven ? 'below' : 'above') + ' the ' + h.side + ' break-even rate.'
    : '';
  const period = h.from + ' to ' + h.through + ' UTC · ' + h.days + ' observed days';
  const caution = (h.count && (h.count < 30 || h.days < 10) ? 'Small sample. ' : '') + limits;
  const evidence = [
    title, 'Current midpoint ' + midpoint + '.', prices?.evidence,
    'Prior favorites in the same series and side. One contract per qualifying event.',
    filter, period, sample, gap, caution,
  ].join(' ');
  return { prices, title, midpoint, filter, sample, gap, period, caution, evidence };
}

export function QuarterComparison({ summary }: { summary: ReturnType<typeof quarterSummary> }) {
  return <section aria-label="Favorite price and history" className="rounded-xl border border-zinc-700 bg-zinc-950/40 p-3 text-xs leading-relaxed text-zinc-300">
    {summary.title && <h4 className="text-sm font-semibold text-white">{summary.title} · {summary.midpoint} midpoint</h4>}
    {summary.prices && <>
      <table aria-label="Required win probabilities" className="my-2 w-full text-right text-[11px] tabular-nums sm:text-sm">
        <thead className="text-zinc-400"><tr>
          <th scope="col" className="text-left">Side</th><th scope="col">Ask</th>
          <th scope="col">Break-even</th><th scope="col">3¢ net</th>
        </tr></thead>
        <tbody className="font-semibold text-white">{summary.prices.rows.map(p =>
          <tr key={p.side} className="border-t border-zinc-800">
            <th scope="row" className="py-1 text-left">{p.side}</th>
            <td>{p.ask}</td><td>{p.breakEven}</td><td>{p.required}</td>
          </tr>)}</tbody>
      </table>
      <p>{requirement} {summary.prices.costNote}</p>
    </>}
    {summary.message ? <p className="mt-1">{summary.message}</p> :
      <div className="mt-2 border-t border-zinc-800 pt-2">
        <p>Past matches · {summary.filter}</p>
        <p className="my-1 text-sm font-semibold tabular-nums text-white">{summary.sample}</p>
        {summary.gap && <p>{summary.gap}</p>}
        <p>{summary.period}</p>
        <p>One contract per qualifying event. {summary.caution}</p>
      </div>
    }
  </section>;
}
