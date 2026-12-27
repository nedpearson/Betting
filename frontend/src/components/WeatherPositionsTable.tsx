import type { PortfolioSummary } from '../types';
import { weatherCityLabel } from '../marketPresentation';
import { pct } from '../oddsReasoning';
import { REFRESH_MS } from '../weatherOddsStore';
import { resultCents, settlementResult } from './portfolioDisplay';
import type { PortfolioHolding } from './usePortfolioHoldings';

const day = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

function positionLabel({ bet, row, odds }: PortfolioHolding) {
  const city = weatherCityLabel(bet.ticker);
  const bracket = row?.strike_type === 'between' && Number.isInteger(row.floor_strike) && Number.isInteger(row.cap_strike)
    ? row.floor_strike + '–' + row.cap_strike + '°F' : row?.label || bet.subtitle;
  const date = Date.parse(odds?.data?.climate_day?.start);
  return {
    name: city && bracket ? city + ' ' + bracket : bet.title,
    date: Number.isFinite(date) ? day.format(date) : null,
  };
}

function Net({ value }: { value: number }) {
  const cents = resultCents(value);
  const tone = cents > 0 ? 'bg-emerald-400/10 text-emerald-300' : cents < 0 ? 'bg-red-400/10 text-red-300' : 'bg-zinc-800 text-zinc-200';
  return <span className={'inline-flex max-w-full items-center gap-1 rounded-lg px-1.5 py-1 font-semibold sm:gap-2 sm:px-3 ' + tone}>
    <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-current sm:size-2.5" />
    <span className="min-w-0 [overflow-wrap:anywhere]">{settlementResult(value)}</span>
  </span>;
}

function pending(h: PortfolioHolding) {
  if (h.closed || ['closed','pending_settlement'].includes(h.snapshot.state)) return 'Awaiting settlement';
  if (h.odds?.loading) return 'Checking…';
  if (!h.odds) return 'No model';
  if (!h.settlement) return 'Check forecast';
  if (h.bet.fees === null) return 'Fees pending';
  return 'Check account';
}

export function WeatherPositionsTable({ holdings, account }: { holdings: PortfolioHolding[]; account: PortfolioSummary }) {
  const rows = holdings.filter(h => h.weather);
  if (!rows.length) return null;
  const complete = account.status === 'verified_live' && account.positions_complete === true &&
    account.positions.length === account.open_positions_count &&
    new Set(holdings.map(h => h.bet.ticker)).size === holdings.length;
  // Preserve fractional cents. An unpriced position must never count as zero.
  const values = rows.flatMap(h => h.settlement?.expected == null ? [] : [h.settlement.expected]);
  const total = complete && values.length === rows.length ? values.reduce((sum, n) => sum + n, 0) : null;
  const missing = !complete ? 'Waiting for a complete Kalshi position list.'
    : values.length + ' of ' + rows.length + ' estimated. The total needs every weather position.';
  return <section className="min-w-0 rounded-2xl border border-zinc-800 bg-zinc-900/50">
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-3 sm:px-5 sm:py-4">
      <h3 className="text-base font-semibold tracking-tight sm:text-lg">Your live weather positions</h3>
      <span className="text-xs text-zinc-400">Forecasts refresh every {REFRESH_MS / 1000}s</span>
    </div>
    <table aria-label="Your live weather positions" className="w-full table-fixed text-xs leading-snug tabular-nums sm:text-base">
      <thead className="border-y border-zinc-800 bg-black/15 text-left text-[11px] text-zinc-300 sm:text-sm">
        <tr>
          <th scope="col" className="w-[36%] py-2 pl-3 font-medium sm:w-[40%] sm:pl-5">Weather bet</th>
          <th scope="col" className="w-[14%] px-1 text-center font-medium">Your side</th>
          <th scope="col" className="w-[22%] px-1 text-center font-medium [overflow-wrap:anywhere]">Win probability</th>
          <th scope="col" className="pl-1 pr-3 text-right font-medium sm:pr-5">Est. P&amp;L after fees</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-zinc-800/80">
        {rows.map((h, i) => {
          const label = positionLabel(h);
          const { settlement, bet } = h;
          return <tr key={bet.ticker + '-' + i} className="hover:bg-white/[0.025]">
            <th scope="row" className="py-2.5 pl-3 text-left font-medium [overflow-wrap:anywhere] sm:pl-5">
              {label.name}
              <span className="mt-0.5 block text-[11px] font-normal text-zinc-400 sm:text-xs">
                {label.date}{label.date && h.source && <span className="hidden sm:inline"> · </span>}
                {h.source && <span className="block sm:inline">{h.source}</span>}
              </span>
            </th>
            <td className="text-center font-semibold text-zinc-200">{bet.side?.toUpperCase() ?? '—'}</td>
            <td className="text-center font-medium">{settlement ? pct(settlement.chance) : '—'}</td>
            <td className="py-2 pr-2 text-right sm:pr-5">{settlement?.expected == null
              ? <span className="text-xs text-amber-200 [overflow-wrap:anywhere]">{pending(h)}</span>
              : <Net value={settlement.expected} />}</td>
          </tr>;
        })}
      </tbody>
      <tfoot className="border-t border-zinc-700 bg-white/[0.035] text-sm sm:text-lg">
        <tr>
          <th scope="row" colSpan={3} className="py-3 pl-3 text-left font-semibold sm:pl-5">Combined expected P&amp;L</th>
          <td className="py-3 pr-2 text-right sm:pr-5" aria-live="polite">{total === null ? '—' : <Net value={total} />}</td>
        </tr>
      </tfoot>
    </table>
    <p className="px-3 py-2.5 text-xs leading-relaxed text-zinc-400 sm:px-5">
      {total === null ? missing : 'Estimated at settlement after fees. The total uses unrounded amounts.'}
    </p>
  </section>;
}
