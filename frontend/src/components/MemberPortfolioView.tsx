import type { Market } from '../types';
import { PortfolioHeading, PortfolioHoldings, PortfolioTotals } from './PortfolioParts';

export interface MemberPosition {
  ticker: string;
  side: 'YES' | 'NO' | null;
  contracts: string | null;
  exposure_dollars: string | null;
  realized_pnl_dollars: string | null;
  fees_paid_dollars: string | null;
  last_updated_ts?: string | null;
}

export interface MemberPortfolio {
  connected: boolean;
  status: string;
  key_id?: string;
  available_cash?: string;
  portfolio_value?: string;
  total_equity?: string;
  positions?: MemberPosition[];
  positions_complete?: boolean;
  checked_at?: string;
  source_updated_ts?: number | null;
  read_only?: boolean;
  error?: string;
}

interface Props {
  connected: boolean;
  portfolio: MemberPortfolio | null;
  markets?: Market[];
  onConnect: () => void;
  onRefresh: () => void;
  loading?: boolean;
}

export function MemberPortfolioView({ connected, portfolio, markets = [], onConnect, onRefresh, loading }: Props) {
  const readable = portfolio?.connected && portfolio.status === 'verified_live';
  const unavailable = portfolio?.status === 'unavailable';
  return (
    <section className="space-y-7 text-zinc-100">
      <PortfolioHeading personal connected={connected} onRefresh={onRefresh} onConnect={connected || unavailable ? onConnect : undefined} loading={loading} />
      {!portfolio && <p role="status" className="rounded-2xl border border-zinc-800 bg-zinc-900/40 p-6 text-sm text-zinc-400">Checking your personal Kalshi connection…</p>}
      {portfolio && !connected && !unavailable && (
        <div className="rounded-2xl border border-zinc-800 bg-zinc-900/40 p-6 sm:p-8">
          <h3 className="text-lg font-medium">See your bets here</h3>
          <p className="mt-3 max-w-xl text-sm leading-relaxed text-zinc-400">Link your own Kalshi account to see your holdings and account values. Your connection is read-only.</p>
          <button onClick={onConnect} className="mt-5 min-h-11 rounded-xl bg-emerald-400 px-4 py-2.5 text-sm font-semibold text-zinc-950 hover:bg-emerald-300">Link My Kalshi</button>
        </div>
      )}
      {(unavailable || (connected && !readable)) && (
        <div role="status" className="rounded-2xl border border-amber-900/60 bg-amber-950/20 p-5 text-sm leading-relaxed text-amber-200">
          {portfolio?.error || 'Your account is linked, but live account data is unavailable. Refresh to try again.'}
        </div>
      )}
      {readable && <>
        <PortfolioTotals cash={portfolio.available_cash} holdingsValue={portfolio.portfolio_value} equity={portfolio.total_equity}
          sourceTime={portfolio.source_updated_ts} checkedAt={portfolio.checked_at} />
        <PortfolioHoldings positions={portfolio.positions} markets={markets} complete={portfolio.positions_complete} />
      </>}
      <p className="text-xs leading-relaxed text-zinc-500">Your own Kalshi link is read-only. Open Kalshi to review a bet, manage an order, or trade. Your funds stay in your personal Kalshi account.</p>
    </section>
  );
}
