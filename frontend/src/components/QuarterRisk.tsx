import { featured, type QuickMarket } from '../quarterHighlights';
import history from '../quarterClusters.json';

const pct = (n: number) => (100 * n).toFixed(2) + '%';
const period = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', dateStyle: 'medium' })
  .formatRange(new Date(history.from), new Date(history.through));

export function QuarterRisk({ rows }: { rows: (QuickMarket | null)[] }) {
  const first = rows[0]?.market;
  if (!first || rows.length !== featured.length || !featured.every(series => rows.some(r => r?.series === series))) return null;
  const open = Date.parse(first.open_time), close = Date.parse(first.close_time);
  if (close - open !== 900000 || !rows.every(r => r && r.favorite && r.seconds > 30 &&
      r.spread > 0 && r.spread <= 3 && Date.parse(r.market.open_time) === open &&
      Date.parse(r.market.close_time) === close)) return null;

  return <aside aria-label="Shared market risk" className="mt-3 rounded-xl border border-amber-300/25 bg-amber-300/5 px-3 pt-3 text-xs leading-relaxed text-zinc-200">
    <strong className="text-amber-200">Shared risk · 28-day history</strong>
    <p className="mt-1">All four favorites lost together in {history.allLost} of {history.windows.toLocaleString('en-US')} windows
      {' '}(<strong>{pct(history.allLost / history.windows)}</strong>) with 5 minutes left.
      {' '}Independent losses would imply {pct(history.independentAllLoseRate)}. This comparison cannot predict the current window.</p>
    <details>
      <summary className="min-h-11 cursor-pointer py-3 font-medium text-amber-200">How losses were counted</summary>
      <p className="pb-2">{period} UTC. Each BTC, ETH, SOL and XRP favorite had a bid above 50¢ and a spread up to 3¢.
        {' '}The independence estimate multiplies the four individual loss rates.</p>
      <p className="pb-3">Of {history.trades.toLocaleString('en-US')} simulated trades, {history.unprofitableWins.toLocaleString('en-US')} picked
        {' '}the winning side but earned no profit after estimated fees and 0.5¢ slippage. The simulation assumes one contract at the ask.</p>
    </details>
  </aside>;
}
