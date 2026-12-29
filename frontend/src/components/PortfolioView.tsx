import { useState } from 'react';
import { ExitAlerts, type Monitor } from './ExitAlerts';
import type { Market, Order, PortfolioSummary, TradeFill } from '../types';
import { PortfolioHeading, PortfolioHoldings, PortfolioTotals } from './PortfolioParts';
import { usePortfolioHoldings } from './usePortfolioHoldings';
import { WeatherPositionsTable } from './WeatherPositionsTable';
import { WeatherResults } from './WeatherResults';
import { PortfolioPlan } from './PortfolioPlan';
import { PaperExits } from './PaperExits';
import { positionRisk } from '../portfolioRisk';
import { useTick } from '../weatherOddsStore';
import { portfolioCount, portfolioMoney, portfolioNumber, portfolioTimestamp, transactionLabel } from './portfolioDisplay';

interface PortfolioViewProps {
  portfolio: PortfolioSummary | null;
  markets?: Market[];
  loading?: boolean;
  onRefresh?: () => void;
  onOpenSettings?: () => void;
}

type AccountTransaction = (Order | TradeFill) & {
  outcome_side?: string | null;
  yes_price?: string | null;
  no_price?: string | null;
  remaining_contracts?: string | null;
  filled_contracts?: string | null;
  net_proceeds?: string | null;
  cash_flow?: string | null;
};

function TradeHistory({ rows, markets, kind, complete }: {
  rows?: AccountTransaction[]; markets: Market[]; kind: 'orders' | 'fills'; complete?: boolean;
}) {
  return (
    <details className="rounded-2xl border border-zinc-800 bg-zinc-900/30 p-5 sm:p-6">
      <summary className="cursor-pointer text-base font-medium text-zinc-200">{kind === 'orders' ? 'Orders' : 'Recent trades'}{rows ? ` (${rows.length} shown)` : ''}</summary>
      <p className="mt-3 text-sm leading-relaxed text-zinc-500">{kind === 'orders' ? 'Orders may be waiting, partially filled, canceled, or completed. Review the current status on Kalshi.' : 'A trade appears here after an order fills. This is recent activity, not your complete account history.'}</p>
      {!rows ? <p className="mt-5 text-sm text-zinc-400">{kind === 'orders' ? 'Orders' : 'Recent trades'} unavailable.</p>
        : rows.length === 0 ? <p className="mt-5 text-sm text-zinc-400">No {kind === 'orders' ? 'orders' : 'recent trades'} returned by Kalshi.</p>
        : <div className="mt-5 divide-y divide-zinc-800">{rows.map((row, index) => {
          const market = markets.find(item => item.ticker === row.ticker);
          const fill = row as TradeFill & AccountTransaction;
          const title = market?.title || row.ticker || 'Market name unavailable';
          const priceAvailable = portfolioNumber(row.price) !== null;
          return (
            <article key={`${'fill_id' in row ? row.fill_id : row.order_id}-${index}`} className="py-4 first:pt-0 last:pb-0">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-baseline sm:justify-between">
                <h4 className="min-w-0 break-words text-sm font-medium text-zinc-200">{title}</h4>
                <span className="shrink-0 text-xs text-zinc-500">{portfolioTimestamp(row.created_time)}</span>
              </div>
              <p className="mt-2 text-sm text-zinc-300">{transactionLabel(row)} · {portfolioCount(row.contracts)} contracts{kind === 'orders' && 'status' in row ? ` · ${row.status || 'Status unavailable'}` : ''}</p>
              {title !== row.ticker && <p className="mt-1 break-all text-xs text-zinc-600">{row.ticker}</p>}
              <dl className="mt-3 grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
                {priceAvailable ? <div><dt className="text-zinc-500">Price per contract</dt><dd className="mt-1 tabular-nums text-zinc-300">{portfolioMoney(row.price)}</dd></div>
                  : <><div><dt className="text-zinc-500">Yes price</dt><dd className="mt-1 tabular-nums text-zinc-300">{portfolioMoney(row.yes_price)}</dd></div><div><dt className="text-zinc-500">No price</dt><dd className="mt-1 tabular-nums text-zinc-300">{portfolioMoney(row.no_price)}</dd></div></>}
                {kind === 'orders' ? <>
                  <div><dt className="text-zinc-500">Contracts remaining</dt><dd className="mt-1 tabular-nums text-zinc-300">{portfolioCount(row.remaining_contracts)}</dd></div>
                  <div><dt className="text-zinc-500">Contracts filled</dt><dd className="mt-1 tabular-nums text-zinc-300">{portfolioCount(row.filled_contracts)}</dd></div>
                </> : <>
                  <div><dt className="text-zinc-500">Fee</dt><dd className="mt-1 tabular-nums text-zinc-300">{portfolioMoney(fill.fee)}</dd></div>
                  <div><dt className="text-zinc-500">{row.action === 'sell' ? 'Sale proceeds after fees' : row.action === 'buy' ? 'Paid including fees' : 'Cash flow'}</dt><dd className="mt-1 tabular-nums text-zinc-300">{portfolioMoney(row.action === 'sell' ? row.net_proceeds : row.action === 'buy' ? fill.total_cost : row.cash_flow)}</dd></div>
                </>}
              </dl>
            </article>
          );
        })}</div>}
      {complete === false && <p className="mt-4 text-xs text-amber-300">More records are available on Kalshi.</p>}
    </details>
  );
}

function Exposure({ account }: { account: PortfolioSummary }) {
  const risk = positionRisk(account, useTick());
  const largest = risk?.clusters[0];
  if (!risk) return <p className="text-xs text-zinc-400">Exposure unavailable. Refresh for a complete, recent position snapshot.</p>;
  if (!largest) return null;
  return <details aria-label="Position exposure" className="rounded-xl border border-zinc-800 p-4 text-sm text-zinc-300">
    <summary className="cursor-pointer break-words">Largest exposure · {largest.event} · {portfolioMoney(String(largest.cost))}
      {largest.share !== null && ' · ' + (largest.share * 100).toFixed(1) + '% of open cost'}</summary>
    <p className="my-3">Open cost {portfolioMoney(String(risk.gross))} before fees. Each row groups bets tied to one daily high or shows a single contract.</p>
    <ul className="space-y-2">{risk.clusters.map(g => <li key={g.event} className="break-words">
      {g.event} · {g.count} {g.count === 1 ? 'position' : 'positions'} · cost {portfolioMoney(String(g.cost))} · settlement loss up to {portfolioMoney(String(g.lossBound))}
    </li>)}</ul>
    <p className="mt-3 text-xs text-zinc-400">Assumes one winning bracket per mapped daily high, $1 per winning contract, and no future trades. Excludes fees, outstanding orders, early exits and voids. Exit liquidity is unverified.</p>
  </details>;
}

export function PortfolioView({ portfolio, markets = [], loading, onRefresh, onOpenSettings }: PortfolioViewProps) {
  // Preserve support for the existing authoritative backend shape, which has no status field.
  const readable = portfolio && (!portfolio.status || portfolio.status === 'verified_live') && Array.isArray(portfolio.positions);
  const [monitor,setMonitor] = useState<Monitor|null>(null);
  const holdings = usePortfolioHoldings(readable ? portfolio : null, markets);
  return (
    <section className="space-y-7 text-zinc-100">
      <PortfolioHeading onRefresh={onRefresh} onConnect={onOpenSettings} loading={loading} connected={Boolean(readable)} />
      {(holdings.some(h=>h.weather) || new URLSearchParams(location.search).get('alerts') === '1') &&
        <ExitAlerts monitor={monitor} setMonitor={setMonitor} holdings={holdings} account={readable ? portfolio : null} />}
      {(holdings.some(h => h.weather) || new URLSearchParams(location.search).get('paper') === '1') &&
        <PaperExits />}
      {!readable ? <div role="status" className="rounded-2xl border border-zinc-800 bg-zinc-900/40 p-6 text-sm leading-relaxed text-zinc-400">
        {loading ? 'Checking your Kalshi account…' : portfolio?.error || 'Your account data is unavailable. Check your account settings, then refresh.'}
      </div> : <>
        <WeatherPositionsTable holdings={holdings} account={portfolio} monitor={monitor} />
        <PortfolioTotals cash={portfolio.available_cash} holdingsValue={portfolio.portfolio_value} equity={portfolio.total_equity}
          sourceTime={portfolio.source_updated_ts} checkedAt={portfolio.verified_at} />
        <Exposure account={portfolio} />
        <PortfolioHoldings holdings={holdings} complete={portfolio.positions_complete} />
        <WeatherResults />
        {!holdings.some(h=>h.weather) && <PortfolioPlan holdings={holdings} account={portfolio}/>}
        <div className="space-y-3">
          <TradeHistory rows={portfolio.orders} markets={markets} kind="orders" complete={portfolio.orders_complete} />
          <TradeHistory rows={portfolio.recent_fills} markets={markets} kind="fills" complete={portfolio.fills_complete} />
        </div>
      </>}
      <p className="text-xs leading-relaxed text-zinc-500">Kalshi access is read-only. Open Kalshi to review a bet, manage an order, or trade.</p>
    </section>
  );
}
