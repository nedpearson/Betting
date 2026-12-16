import React, { useEffect } from 'react';
import { BarChart3, RefreshCw, Wallet } from 'lucide-react';
import type { PortfolioSummary, FeedHealth } from '../types';
import type { MemberPortfolio } from './MemberPortfolioView';
import { useAuth } from './AuthGate';

export type FreshnessState = 'LIVE' | 'DELAYED' | 'STALE' | 'OFFLINE' | 'UNVERIFIED';
interface HeaderProps {
  portfolio: PortfolioSummary | null;
  memberPortfolio?: MemberPortfolio | null;
  feeds: FeedHealth[];
  onTriggerKillSwitch: () => void;
  onRefresh: () => void;
  isRefreshing: boolean;
  onOpenAccount: () => void;
  onOpenInstall?: () => void;
  isKalshiConnected?: boolean;
  isHalted?: boolean;
  onResumeTrading?: () => void;
  dataFreshness?: FreshnessState;
  lastDataAgeSec?: number;
}

export const Header: React.FC<HeaderProps> = ({ portfolio, memberPortfolio, onRefresh, isRefreshing, onOpenAccount, dataFreshness = 'UNVERIFIED', lastDataAgeSec = 0 }) => {
  const { user } = useAuth();
  const isOwner = user?.role === 'owner';
  const cash = isOwner ? portfolio?.available_cash : memberPortfolio?.status === 'verified_live' ? memberPortfolio.available_cash : null;
  const cashValid = typeof cash === 'string' && cash.trim() !== '' && Number.isFinite(Number(cash));
  const balance = cashValid ? new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(Number(cash))
    : !isOwner && memberPortfolio?.connected === false ? 'Link account'
    : isOwner && (portfolio as { status?: unknown } | null | undefined)?.status === 'unauthenticated' ? 'Not connected' : 'Unavailable';
  useEffect(() => {
    const saved = localStorage.getItem('boi_ui_scale');
    if (saved && ['normal', 'large', 'xlarge', 'jumbo'].includes(saved)) document.documentElement.setAttribute('data-ui-scale', saved);
  }, []);
  const status = dataFreshness === 'UNVERIFIED' ? 'Quote time unverified' : dataFreshness === 'LIVE' ? `Prices fetched ${lastDataAgeSec}s ago` : dataFreshness === 'OFFLINE' ? 'Offline' : `Prices fetched ${lastDataAgeSec < 120 ? lastDataAgeSec + 's' : Math.floor(lastDataAgeSec / 60) + 'm'} ago${dataFreshness === 'STALE' ? ' · stale' : ''}`;
  const dot = dataFreshness === 'LIVE' ? 'bg-emerald-400' : dataFreshness === 'UNVERIFIED' ? 'bg-zinc-500' : dataFreshness === 'OFFLINE' ? 'bg-rose-400' : 'bg-amber-400';
  return <header className="sticky top-0 z-40 border-b border-zinc-800/80 bg-[#0b1114]/95 px-4 backdrop-blur-xl sm:px-6">
    <div className="mx-auto flex min-h-20 max-w-7xl items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-2.5"><div className="hidden h-10 w-10 items-center justify-center rounded-xl bg-emerald-400/15 text-emerald-300 min-[380px]:flex"><BarChart3 className="h-6 w-6" /></div><div><h1 className="text-xl font-semibold tracking-tight text-white">Betting<span className="ml-2 hidden text-xs font-normal text-zinc-500 sm:inline">by BridgeBox</span></h1><p title={`Authoritative data freshness: ${dataFreshness}`} className="mt-0.5 flex items-center gap-1.5 text-[11px] text-zinc-400"><span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dot}`} />{status}</p></div></div>
      <div className="flex shrink-0 items-center gap-2"><button type="button" onClick={onOpenAccount} title={isOwner ? 'Your Kalshi portfolio' : 'Link or manage your own Kalshi account'} aria-label={`My Kalshi account: ${balance}`} className="flex min-h-11 items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900/70 px-3 text-left hover:border-zinc-600"><Wallet className="hidden h-4 w-4 text-emerald-300 sm:block" /><span><span className="block text-[10px] text-zinc-500">Available cash</span><span className="block text-xs font-semibold tabular-nums text-zinc-100 sm:text-sm">{balance}</span></span></button><button type="button" onClick={onRefresh} disabled={isRefreshing} aria-label="Refresh all market data and portfolios" title="Refresh all market data and portfolios" className="flex h-11 w-11 items-center justify-center rounded-xl text-zinc-400 hover:bg-zinc-800 hover:text-white disabled:opacity-50"><RefreshCw className={`h-4 w-4 ${isRefreshing ? 'animate-spin' : ''}`} /></button></div>
    </div>
  </header>;
};
