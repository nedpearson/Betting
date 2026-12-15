import React from 'react';
import { Briefcase, ShieldCheck, RefreshCw, Link2, ExternalLink, AlertTriangle } from 'lucide-react';

export interface MemberPosition {
  ticker: string;
  side: 'YES' | 'NO';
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
  onConnect: () => void;
  onRefresh: () => void;
  loading?: boolean;
}

export function MemberPortfolioView({ connected, portfolio, onConnect, onRefresh, loading }: Props) {
  const readable = portfolio?.connected && portfolio.status === 'verified_live';
  const unavailable = portfolio?.status === 'unavailable';
  return (
    <section className="space-y-5 text-zinc-100">
      <div className="rounded-3xl border border-zinc-700 bg-[#10171b] p-5 sm:p-6">
        <div className="flex flex-wrap items-center gap-3 justify-between">
          <div>
            <h2 className="font-black text-xl flex gap-2 items-center"><Briefcase className="text-emerald-400" /> My Kalshi Portfolio</h2>
            <p className="text-xs text-zinc-400 mt-2">Your account only • Never shared with other members</p>
          </div>
          <div className="flex gap-2">
            <button onClick={onRefresh} disabled={loading}
              className="border border-zinc-700 p-2.5 rounded-xl hover:bg-zinc-800 disabled:opacity-50"
              aria-label="Refresh your Kalshi portfolio"><RefreshCw className="w-4 h-4" /></button>
            <button onClick={onConnect}
              className="bg-emerald-500 text-zinc-950 px-4 py-2 rounded-xl font-bold text-sm flex gap-2 items-center">
              <Link2 className="w-4 h-4" /> {connected ? 'Manage Account' : 'Link My Kalshi'}
            </button>
          </div>
        </div>
        <div className="mt-4 flex gap-2 items-start rounded-xl border border-sky-800/60 bg-sky-950/30 p-3 text-xs text-sky-200">
          <ShieldCheck className="w-4 h-4 shrink-0" />
          Your own Kalshi link is read-only. Shared research is provided by the website;
          your trades and exchange funds remain under your personal Kalshi account.
        </div>
        {!portfolio && <p role="status" className="pt-5 text-sm text-zinc-400">Checking your personal Kalshi connection…</p>}
        {portfolio && !connected && !unavailable && (
          <div className="pt-7 pb-4 text-zinc-300 text-sm">
            <p>No personal Kalshi account linked yet. Select <strong>Link My Kalshi</strong> to connect your own account securely.</p>
          </div>
        )}
        {(unavailable || (connected && !readable)) && (
          <div className="mt-5 p-4 rounded-xl bg-amber-950/30 border border-amber-800/60 text-amber-200 text-sm flex gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            {portfolio?.error || 'Your account is linked, but live balances are currently unavailable. No cached balances will be shown as live.'}
          </div>
        )}
      </div>
      {readable && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {[
              ['Available Cash', portfolio.available_cash],
              ['Portfolio Value', portfolio.portfolio_value],
              ['Total Equity', portfolio.total_equity],
            ].map(([label, amount]) => (
              <div key={label} className="rounded-2xl border border-zinc-700 bg-[#10171b] p-4">
                <div className="text-xs text-zinc-400">{label}</div>
                <div className="font-mono text-lg sm:text-2xl text-emerald-300 font-bold mt-1">
                  {amount === undefined ? 'Unavailable' : '$' + amount}
                </div>
              </div>
            ))}
          </div>
          <div className="rounded-2xl border border-zinc-700 bg-[#10171b] p-5">
            <div className="flex flex-wrap justify-between items-center gap-3">
              <h3 className="font-bold text-lg">Your Open Positions</h3>
              <a href="https://kalshi.com/portfolio" target="_blank" rel="noopener noreferrer"
                className="text-emerald-300 underline text-sm flex items-center gap-1">
                Open My Kalshi <ExternalLink className="w-3.5 h-3.5" />
              </a>
            </div>
            {portfolio.positions?.length ? (
              <div className="mt-3 space-y-3">
                {portfolio.positions.map((position) => (
                  <div key={position.ticker} className="p-3 rounded-xl border border-zinc-800 bg-zinc-950">
                    <p className="font-mono text-sm break-all font-semibold">{position.ticker}</p>
                    <div className="mt-1 grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs text-zinc-300">
                      <div>Side: <strong>{position.side}</strong></div>
                      <div>Contracts: <strong>{position.contracts ?? 'Unavailable'}</strong></div>
                      <div>Exposure: <strong>{position.exposure_dollars === null ? 'Unavailable' : '$' + position.exposure_dollars}</strong></div>
                      <div>Realized P&amp;L: <strong>{position.realized_pnl_dollars === null ? 'Unavailable' : '$' + position.realized_pnl_dollars}</strong></div>
                    </div>
                  </div>
                ))}
              </div>
            ) : <p className="text-zinc-400 text-sm mt-4">No open positions returned by Kalshi.</p>}
            {portfolio.positions_complete === false && (
              <p className="text-amber-300 text-xs mt-3">Additional positions exist. Open Kalshi to view the complete portfolio.</p>
            )}
            <p className="text-xs text-zinc-500 mt-4">
              Checked {portfolio.checked_at ? new Date(portfolio.checked_at).toLocaleString() : 'recently'}.
              Balances are exchange-reported, not predictions.
            </p>
          </div>
        </>
      )}
    </section>
  );
}
