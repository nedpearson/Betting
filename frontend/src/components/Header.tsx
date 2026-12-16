import React, { useEffect } from 'react';
import { BarChart3, RefreshCw, Wallet } from 'lucide-react';
import type { PortfolioSummary, FeedHealth } from '../types';
import { portfolioMoney } from './portfolioDisplay';

export type FreshnessState = 'LIVE' | 'DELAYED' | 'STALE' | 'OFFLINE' | 'UNVERIFIED';

interface HeaderProps {
  portfolio: PortfolioSummary | null;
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
  voiceSlot?: React.ReactNode;
}

export const Header: React.FC<HeaderProps> = ({ portfolio, onRefresh, isRefreshing, onOpenAccount, dataFreshness = 'UNVERIFIED', lastDataAgeSec = 0 , voiceSlot}) => {
  const portfolioStatus = (portfolio as { status?: unknown } | null | undefined)?.status;
  const balance = portfolioStatus === 'unauthenticated' ? 'Not connected' : portfolioMoney(portfolio?.available_cash);
  useEffect(() => {
    try {
      const saved = localStorage.getItem('boi_ui_scale');
      if (saved && ['normal', 'large', 'xlarge', 'jumbo'].includes(saved)) document.documentElement.setAttribute('data-ui-scale', saved);
    } catch { /* The default scale works when browser storage is unavailable. */ }
  }, []);
  const status = dataFreshness === 'UNVERIFIED' ? 'Quote time unverified' : dataFreshness === 'LIVE' ? `Prices fetched ${lastDataAgeSec}s ago` : dataFreshness === 'OFFLINE' ? 'Offline' : `Prices fetched ${lastDataAgeSec < 120 ? lastDataAgeSec + 's' : Math.floor(lastDataAgeSec / 60) + 'm'} ago${dataFreshness === 'STALE' ? ' · stale' : ''}`;
  const dot = dataFreshness === 'LIVE' ? 'bg-emerald-400' : dataFreshness === 'UNVERIFIED' ? 'bg-zinc-500' : dataFreshness === 'OFFLINE' ? 'bg-rose-400' : 'bg-amber-400';

  return <header className="sticky top-0 z-40 border-b border-zinc-800/80 bg-[#0b1114]/95 px-4 backdrop-blur-xl sm:px-6">
    <div className="mx-auto flex min-h-20 max-w-7xl items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-2.5"><div className="hidden h-10 w-10 items-center justify-center rounded-xl bg-emerald-400/15 text-emerald-300 min-[380px]:flex"><BarChart3 className="h-6 w-6" /></div><div><h1 className="text-xl font-semibold tracking-tight text-white">Betting<span className="ml-2 hidden text-xs font-normal text-zinc-500 sm:inline">by BridgeBox</span></h1><p title={`Authoritative data freshness: ${dataFreshness}`} className="mt-0.5 flex items-center gap-1.5 text-[11px] text-zinc-400"><span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dot}`} />{status}</p></div></div>
      <div className="flex shrink-0 items-center gap-2"><button type="button" onClick={onOpenAccount} title="Your Kalshi portfolio" aria-label={`My Kalshi account: ${balance}`} className="flex min-h-11 items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900/70 px-3 text-left hover:border-zinc-600"><Wallet className="hidden h-4 w-4 text-emerald-300 sm:block" /><span><span className="block text-[10px] text-zinc-500">Available cash</span><span className="block text-xs font-semibold tabular-nums text-zinc-100 sm:text-sm">{balance}</span></span></button>{voiceSlot}<button type="button" onClick={onRefresh} disabled={isRefreshing} aria-label="Refresh all market data and portfolios" title="Refresh all market data and portfolios" className="flex h-11 w-11 items-center justify-center rounded-xl text-zinc-400 hover:bg-zinc-800 hover:text-white disabled:opacity-50"><RefreshCw className={`h-4 w-4 ${isRefreshing ? 'animate-spin' : ''}`} /></button></div>
    </div>
  </header>;
};
