import { MarketOverview } from './components/MarketOverview';
import { MarketReviewPanel } from './components/MarketReviewPanel';
import { ResearchTerminal } from './components/ResearchTerminal';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { 
  Header
} from './components/Header';
import type { FreshnessState } from './components/Header';
import { useAuth } from './components/AuthGate';
import { MemberKalshiModal } from './components/MemberKalshiModal';
import { MemberPortfolioView } from './components/MemberPortfolioView';
import type { MemberPortfolio } from './components/MemberPortfolioView';
import { 
  AgentCommandCenter 
} from './components/AgentCommandCenter';
import { 
  PortfolioView 
} from './components/PortfolioView';
import { 
  RiskControls 
} from './components/RiskControls';
import { 
  FeedHealthView 
} from './components/FeedHealthView';
import { 
  CalibrationView 
} from './components/CalibrationView';
import { 
  AccountModal 
} from './components/AccountModal';
import { 
  MobileNav
} from './components/MobileNav';
import type { MainTabType } from './components/MobileNav';
import { 
  TradeDrawer 
} from './components/TradeDrawer';
import { 
  WatchlistView 
} from './components/WatchlistView';
import { 
  InstallPwaModal 
} from './components/InstallPwaModal';
import { 
  MobileMoreModal 
} from './components/MobileMoreModal';
import { 
  useWatchlist 
} from './hooks/useWatchlist';

import type {
  BestTradeResponse,
  Opportunity,
  Market,
  AgentSnapshot,
  FeedHealth,
  PortfolioSummary,
  CalibrationReport,
} from './types';

import {
  fetchBestTrade,
  fetchOpportunities,
  fetchMarkets,
  fetchAgents,
  fetchPortfolio,
  fetchMemberPortfolio,
  fetchHealth,
  fetchCalibration,
  triggerKillSwitch,
  resumeTrading,
  fetchKillSwitchStatus,
  placeOrder,
} from './api';

import { 
  Compass, 
  Layers, 
  Bot, 
  Briefcase, 
  Activity, 
  Target, 
  Globe, 
  CheckCircle2, 
  AlertTriangle,
  Key,
  Star,
  Download,
  WifiOff
} from 'lucide-react';

export const App: React.FC = () => {
  const { user } = useAuth();
  // A different verified identity gets fresh account state and no previous private dialogs.
  return user ? <AccountApp key={`${user.id}:${user.role}`} /> : null;
};

const AccountApp: React.FC = () => {
  const { user } = useAuth();
  const isOwner = user?.role === 'owner';
  const [activeTab, setActiveTab] = useState<MainTabType>(() => { const tab = new URLSearchParams(window.location.search).get('tab'); return tab === 'portfolio' || tab === 'watchlist' ? tab : 'decision'; });
  const [watchlistSelection, setWatchlistSelection] = useState<Market | null>(null);

  const [bestTrade, setBestTrade] = useState<BestTradeResponse | null>(null);
  const [opportunities, setOpportunities] = useState<Opportunity[]>([]);
  const [markets, setMarkets] = useState<Market[]>([]);
  const [agents, setAgents] = useState<AgentSnapshot[]>([]);
  const [portfolio, setPortfolio] = useState<PortfolioSummary | null>(null);
  const [memberPortfolio, setMemberPortfolio] = useState<MemberPortfolio | null>(null);
  const [feeds, setFeeds] = useState<FeedHealth[]>([]);
  const [calibration, setCalibration] = useState<CalibrationReport | null>(null);
  const [isHalted, setIsHalted] = useState<boolean>(false);

  const [isAccountModalOpen, setIsAccountModalOpen] = useState(false);
  const [isMemberAccountModalOpen, setIsMemberAccountModalOpen] = useState(false);
  const [isInstallModalOpen, setIsInstallModalOpen] = useState(false);
  const [isMoreModalOpen, setIsMoreModalOpen] = useState(false);
  const [deferredPrompt, setDeferredPrompt] = useState<any>(null);

  const isKalshiConnected = isOwner
    ? portfolio?.status === 'verified_live' && !portfolio.error
    : Boolean(memberPortfolio?.connected && memberPortfolio.status === 'verified_live' && !memberPortfolio.error);

  const [isRefreshing, setIsRefreshing] = useState(false);
  const refreshInFlight = useRef<Promise<void> | null>(null);
  const mutationRevision = useRef(0);
  const lastRefreshStart = useRef({ time: -Infinity, mutationRevision: -1 });
  const [refreshRevision, setRefreshRevision] = useState(0);
  const [isExecuting, setIsExecuting] = useState(false);
  const [activeTradeMarket, setActiveTradeMarket] = useState<Market | null>(null);
  const [tradeDefaults, setTradeDefaults] = useState<{
    side: 'yes' | 'no';
    contracts: number;
    price: number;
  }>({
    side: 'yes',
    contracts: 12,
    price: 0.39,
  });

  const [selectedOppIndex, setSelectedOppIndex] = useState<number>(0);

  const [toastMessage, setToastMessage] = useState<{ text: string; type: 'success' | 'warn' | 'info' } | null>(null);
  const [orderReceipt, setOrderReceipt] = useState<{
    ticker: string;
    side: 'yes' | 'no';
    contracts: number;
    price: number;
    status: string;
    orderId?: string;
    fees?: string;
    totalCost?: string;
    message?: string;
  } | null>(null);

  // Watchlist integration
  const { watchlist, isWatchlisted, toggleWatchlist, loading: watchlistLoading, error: watchlistError } = useWatchlist();
  const watchlistActions = { isWatchlisted, onToggleWatchlist: toggleWatchlist, watchlistLoading };

  // Truthful data freshness and connectivity monitoring
  const [isOnline, setIsOnline] = useState<boolean>(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const [lastDataReceivedAt, setLastDataReceivedAt] = useState<number>(0);
  const [lastDataAgeSec, setLastDataAgeSec] = useState<number>(0);

  const showToast = (text: string, type: 'success' | 'warn' | 'info' = 'info') => {
    setToastMessage({ text, type });
    setTimeout(() => setToastMessage(null), 6000);
  };

  // Capture PWA install prompt event
  useEffect(() => {
    const handleBeforeInstall = (e: any) => {
      e.preventDefault();
      setDeferredPrompt(e);
    };
    window.addEventListener('beforeinstallprompt', handleBeforeInstall);
    return () => window.removeEventListener('beforeinstallprompt', handleBeforeInstall);
  }, []);

  // Online / offline network event listeners
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      showToast('Network connection restored. Revalidating live markets...', 'success');
      refreshAll();
    };
    const handleOffline = () => {
      setIsOnline(false);
      showToast('Device is offline. Real-money order execution is disabled.', 'warn');
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Compute second-by-second data age
  useEffect(() => {
    const timer = setInterval(() => {
      setLastDataAgeSec(Math.max(0, Math.floor((Date.now() - lastDataReceivedAt) / 1000)));
    }, 1000);
    return () => clearInterval(timer);
  }, [lastDataReceivedAt]);

  const dataFreshness: FreshnessState = !isOnline
    ? 'OFFLINE'
    : !lastDataReceivedAt ? 'UNVERIFIED'
    // Server cache (up to 45s) plus the 30s poll means up to ~75s is current.
    : lastDataAgeSec < 90
    ? 'LIVE'
    : lastDataAgeSec < 240
    ? 'DELAYED'
    : 'STALE';

  const refreshAll = useCallback((): Promise<void> => {
    if (refreshInFlight.current) return refreshInFlight.current;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return Promise.resolve(); // Do not attempt fetch while device is disconnected
    }

    let requestRevision = mutationRevision.current;
    const refresh = (async () => {
      setIsRefreshing(true);
      try {
        // Keep balance reads below one per second, including reads queued by writes.
        // The shared promise also coalesces normal events during this short wait.
        const delay = Math.max(0, 1100 - (performance.now() - lastRefreshStart.current.time));
        if (delay > 0) await new Promise<void>(resolve => window.setTimeout(resolve, delay));
        requestRevision = mutationRevision.current;
        lastRefreshStart.current = { time: performance.now(), mutationRevision: requestRevision };
        const [bt, opps, mkts, agts, port, hlt, cal, ks] = await Promise.allSettled([
          fetchBestTrade(),
          fetchOpportunities(),
          fetchMarkets(),
          fetchAgents(),
          isOwner ? fetchPortfolio() : fetchMemberPortfolio(),
          fetchHealth(),
          fetchCalibration(),
          isOwner ? fetchKillSwitchStatus() : Promise.resolve(null),
        ]);

        // A confirmed mutation supersedes every read started before it completed.
        if (requestRevision !== mutationRevision.current) return;

        setBestTrade(bt.status === 'fulfilled' ? bt.value : null);
        setOpportunities(opps.status === 'fulfilled' ? opps.value : []);
        setMarkets(prev => mkts.status === 'fulfilled' ? mkts.value : prev.map(m => ({
          ...m, is_stale: true, yes_bid: null, yes_ask: null, no_bid: null, no_ask: null, spread: null,
        })));
        setAgents(agts.status === 'fulfilled' ? agts.value : []);
        // A failed read replaces the previous account snapshot and verification state.
        if (isOwner) {
          const account = port.status === 'fulfilled' ? port.value as PortfolioSummary : null;
          setPortfolio(account?.status === 'verified_live' && !account.error ? account : {
            status: account?.status === 'unauthenticated' ? 'unauthenticated' : 'unavailable',
            error: typeof account?.error === 'string' ? account.error : 'Your account could not be checked. Refresh to try again.',
            starting_bankroll: null, available_cash: null, portfolio_value: null, total_equity: null,
            total_cost_basis: null, total_open_risk: null, unrealized_pnl: null, realized_pnl: null,
            total_fees: null, drawdown_pct: null, open_positions_count: 0, positions: [],
            orders: [], resting_orders: [], recent_fills: [],
          });
          setMemberPortfolio(null);
        } else {
          setPortfolio(null);
          setMemberPortfolio(port.status === 'fulfilled' ? port.value as MemberPortfolio : {
            connected: false,
            status: 'unavailable',
            error: 'Your account could not be checked. Refresh to try again.',
          });
        }
        setFeeds(hlt.status === 'fulfilled' ? hlt.value : []);
        setCalibration(cal.status === 'fulfilled' ? cal.value : null);
        if (ks.status === 'fulfilled' && ks.value) {
          setIsHalted(Boolean(ks.value.is_halted || ks.value.status === 'HALTED'));
        }

        // Freshness = newest time the server actually fetched a live (non-stale) quote from Kalshi.
        const fetchTimes = mkts.status === 'fulfilled'
          ? mkts.value.filter(m => !m.is_stale && typeof m.fetched_at === 'string').map(m => Date.parse(m.fetched_at!)).filter(t => Number.isFinite(t) && t <= Date.now() + 5000)
          : [];
        setLastDataReceivedAt(fetchTimes.length ? Math.min(Date.now(), Math.max(...fetchTimes)) : 0);
      } catch (err) {
        if (requestRevision === mutationRevision.current) {
          setPortfolio(null);
          setMemberPortfolio(null);
        }
        console.error('Error refreshing data', err);
      } finally {
        setIsRefreshing(false);
        if (requestRevision === mutationRevision.current) setRefreshRevision(revision => revision + 1);
      }
    })();
    refreshInFlight.current = refresh.finally(() => { refreshInFlight.current = null; });
    return refreshInFlight.current;
  }, [isOwner]);

  const refreshAfterMutation = useCallback((): Promise<void> => {
    const revision = ++mutationRevision.current;
    const pending = refreshInFlight.current;
    // Normal refreshes share a request; completed writes require a later read.
    // Multiple writes completed during the same request share that later read.
    return pending ? pending.then(() => {
      // A refresh waiting for the balance interval may already have read after this write.
      if (lastRefreshStart.current.mutationRevision >= revision) return refreshInFlight.current ?? undefined;
      return refreshAll();
    }) : refreshAll();
  }, [refreshAll]);

  // Mobile Efficiency: Visibility-Aware Polling (stops completely in background)
  useEffect(() => {
    refreshAll();

    let pollInterval: any = null;

    const startPolling = () => {
      if (!pollInterval) {
        // Poll every 30 seconds in the foreground (the only update mechanism). The server
        // caches Kalshi quotes for up to 45s, so polling faster only adds function calls.
        pollInterval = setInterval(refreshAll, 30000);
      }
    };

    const stopPolling = () => {
      if (pollInterval) {
        clearInterval(pollInterval);
        pollInterval = null;
      }
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        // Battery Saver: stop polling completely when phone is locked or tab is hidden
        stopPolling();
      } else {
        // Instant foreground wake: refresh immediately and resume polling
        refreshAll();
        startPolling();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    startPolling();


    return () => {
      stopPolling();
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [refreshAll]);

  const handleOpenAccount = () => {
    if (isOwner) setIsAccountModalOpen(true);
    else setIsMemberAccountModalOpen(true);
  };

  const handleOpenTradeDrawer = (
    ticker: string,
    side: 'yes' | 'no',
    contracts: number,
    price: number
  ) => {
    if (!isOwner) {
      showToast('Your Kalshi link is read-only. Review and place trades in your own Kalshi account.', 'info');
      return;
    }
    const found = markets.find((m) => m.ticker === ticker);
    const m: Market = found || {
      ticker,
      title: ticker,
      category: 'Sports',
      status: 'active',
      yes_bid: price.toFixed(4),
      yes_ask: price.toFixed(4),
      spread: '0.01',
      is_stale: false,
    };
    setTradeDefaults({ side, contracts, price });
    setActiveTradeMarket(m);
  };

  const handleConfirmOrder = async (
    ticker: string,
    side: 'yes' | 'no',
    contracts: number,
    price: number
  ) => {
    if (!isOwner) return;
    if (!isOnline) {
      showToast('Cannot execute trade: Device is offline. Reconnect to trade.', 'warn');
      return;
    }

    setIsExecuting(true);
    try {
      const res = await placeOrder(ticker, side, contracts, price);
      if (['FILLED', 'PLACED', 'executed', 'resting', 'partially_filled'].includes(res.status)) {
        showToast(`Order confirmed: ${contracts}x ${ticker} ${side.toUpperCase()} @ $${price.toFixed(4)} (Status: ${res.status.toUpperCase()})`, 'success');
        setOrderReceipt({
          ticker,
          side,
          contracts,
          price,
          status: res.status ? res.status.toUpperCase() : 'EXECUTED',
          orderId: res.order_id,
          fees: res.fees,
          totalCost: ((contracts * price) + parseFloat(res.fees || '0')).toFixed(2),
          message: res.message,
        });
      } else if (res.status === 'REJECTED' || res.status === 'rejected' || res.status === 'BACKEND_ERROR' || !res.success) {
        const diagMsg = res.balance_diagnostics?.remediation ? ` - ${res.balance_diagnostics.remediation}` : '';
        showToast(`${res.reason || res.detail || 'Execution rejected'}${diagMsg}`, 'warn');
      } else {
        showToast(`Order response: ${res.status || 'Received'}`, 'info');
      }
      refreshAfterMutation();
    } catch (err) {
      console.error('Failed to place order', err);
      showToast('Error sending order to engine API', 'warn');
    } finally {
      setIsExecuting(false);
      setActiveTradeMarket(null);
    }
  };

  const handleResumeTrading = async () => {
    if (!isOwner) return;
    try {
      const res = await resumeTrading();
      // Trust only the server's confirmed state; never assume the change applied.
      setIsHalted(Boolean(res?.is_halted));
      if (res?.error) showToast(res.error, 'warn');
      else showToast(`TRADING RESUMED: ${res.reason || 'Safety halt cleared'}`, 'success');
      refreshAfterMutation();
    } catch (err) {
      console.error('Failed to resume trading', err);
      showToast('Failed to resume trading', 'warn');
    }
  };

  const handleTriggerKillSwitch = async () => {
    if (!isOwner) return;
    try {
      const res = await triggerKillSwitch();
      setIsHalted(Boolean(res?.is_halted));
      if (res?.error) showToast(res.error, 'warn');
      else showToast(`EMERGENCY KILL SWITCH ACTIVATED: ${res.reason || 'All trading paused'}`, 'warn');
      refreshAfterMutation();
    } catch (err) {
      console.error('Failed to trigger kill switch', err);
      showToast('Failed to trigger kill switch', 'warn');
    }
  };

  return (
    <div className="min-h-screen bg-[#070b0e] text-slate-200 flex flex-col font-sans selection:bg-emerald-500/20 selection:text-emerald-300 relative overflow-x-hidden">
      {/* Ambient background glow */}
      <div className="fixed top-0 left-1/2 -translate-x-1/2 w-[1000px] h-[350px] bg-emerald-500/5 blur-[120px] pointer-events-none rounded-full z-0" />

      {/* Offline Status Warning Sticky Bar */}
      {!isOnline && (
        <div className="bg-rose-950/95 border-b border-rose-800 text-rose-200 px-4 py-2.5 flex items-center justify-center gap-2 text-xs font-mono font-bold sticky top-0 z-50 shadow-lg">
          <WifiOff className="w-4 h-4 text-rose-400 shrink-0" />
          <span>DEVICE IS OFFLINE: Market prices are paused and live order execution is disabled.</span>
        </div>
      )}

      {/* Top Header with Truthful Freshness Indicator */}
      <Header
        portfolio={portfolio}
        memberPortfolio={memberPortfolio}
        feeds={feeds}
        onTriggerKillSwitch={handleTriggerKillSwitch}
        onResumeTrading={handleResumeTrading}
        isHalted={isHalted}
        onRefresh={refreshAll}
        isRefreshing={isRefreshing}
        onOpenAccount={handleOpenAccount}
        onOpenInstall={() => setIsInstallModalOpen(true)}
        isKalshiConnected={isKalshiConnected}
        dataFreshness={dataFreshness}
        lastDataAgeSec={lastDataAgeSec}
      />

      {/* Safety Halt Active Sticky Banner */}
      {isOwner && isHalted && (
        <div className="bg-rose-950/90 border-b border-rose-850 text-rose-200 px-4 py-3 flex flex-wrap items-center justify-between gap-3 z-30 relative backdrop-blur-sm">
          <div className="flex items-center gap-2.5 text-xs sm:text-sm font-mono font-medium">
            <AlertTriangle className="h-4 w-4 text-rose-400 shrink-0 animate-pulse" />
            <span>
              <strong>EMERGENCY SAFETY HALT ENGAGED:</strong> Order execution is paused.
            </span>
          </div>
          <button
            onClick={handleResumeTrading}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-bold text-xs font-mono shadow-md transition active:scale-95 cursor-pointer"
          >
            <span>RESUME TRADING NOW</span>
          </button>
        </div>
      )}

      {/* Account Settings & Kalshi Linking Modal */}
      {isOwner && <AccountModal
        isOpen={isAccountModalOpen}
        onClose={() => setIsAccountModalOpen(false)}
        portfolio={portfolio}
        isRefreshing={isRefreshing}
        onRefresh={refreshAll}
      />}
      {!isOwner && <MemberKalshiModal
        isOpen={isMemberAccountModalOpen}
        onClose={() => setIsMemberAccountModalOpen(false)}
        onChanged={() => void refreshAfterMutation()}
      />}

      {/* Install PWA Modal */}
      <InstallPwaModal
        isOpen={isInstallModalOpen}
        onClose={() => setIsInstallModalOpen(false)}
        deferredPrompt={deferredPrompt}
      />

      {/* Mobile More Navigation Drawer */}
      <MobileMoreModal
        isOpen={isMoreModalOpen}
        onClose={() => setIsMoreModalOpen(false)}
        onSelectTab={setActiveTab}
        onOpenAccount={handleOpenAccount}
        onOpenInstall={() => setIsInstallModalOpen(true)}
        onTriggerKillSwitch={isHalted ? handleResumeTrading : handleTriggerKillSwitch}
        isHalted={isHalted}
        isKalshiConnected={isKalshiConnected}
        isOwner={isOwner}
      />

      {/* Global Interactive Trade Execution Drawer */}
      {isOwner && <TradeDrawer
        market={activeTradeMarket}
        isOpen={Boolean(activeTradeMarket)}
        onClose={() => setActiveTradeMarket(null)}
        onExecute={handleConfirmOrder}
        isExecuting={isExecuting}
        initialSide={tradeDefaults.side}
        initialContracts={tradeDefaults.contracts}
        initialPrice={tradeDefaults.price}
        availableCash={portfolio?.available_cash}
        isOffline={!isOnline}
      />}

      {/* Order Execution Live Receipt Modal */}
      {isOwner && orderReceipt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/85 backdrop-blur-md animate-in fade-in">
          <div className="bg-[#0b1013] border-2 border-emerald-500/50 rounded-3xl max-w-md w-full p-6 sm:p-7 shadow-2xl space-y-5 animate-in zoom-in-95">
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-2xl bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center text-emerald-400 shrink-0">
                <CheckCircle2 className="w-7 h-7" />
              </div>
              <div>
                <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-400 font-bold uppercase tracking-wider">
                  KALSHI CLEARING: {orderReceipt.status}
                </span>
                <h3 className="text-xl font-black text-white mt-0.5">
                  Order Successfully Placed!
                </h3>
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-zinc-950 border border-zinc-800 space-y-3 font-mono text-xs">
              <div className="flex justify-between items-center pb-2 border-b border-zinc-800">
                <span className="text-zinc-400">Market</span>
                <span className="font-bold text-white text-right">{orderReceipt.ticker}</span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-zinc-400">Outcome &amp; Size</span>
                <span className={`font-black ${orderReceipt.side === 'yes' ? 'text-emerald-400' : 'text-rose-400'}`}>
                  BUY {orderReceipt.side.toUpperCase()} ({orderReceipt.contracts} contracts)
                </span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-zinc-400">Limit Price</span>
                <span className="font-bold text-white">${orderReceipt.price.toFixed(4)} ({(orderReceipt.price * 100).toFixed(1)}¢)</span>
              </div>
              {orderReceipt.fees && (
                <div className="flex justify-between items-center">
                  <span className="text-zinc-400">Taker Fees</span>
                  <span className="font-bold text-amber-400">${parseFloat(orderReceipt.fees).toFixed(4)}</span>
                </div>
              )}
              <div className="flex justify-between items-center pt-2 border-t border-zinc-800">
                <span className="text-white font-bold">Total Capital Committed</span>
                <span className="font-black text-emerald-400 text-sm">${orderReceipt.totalCost}</span>
              </div>
              {orderReceipt.orderId && (
                <div className="pt-1 text-[10px] text-zinc-500 truncate">
                  Exchange Order ID: {orderReceipt.orderId}
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3 pt-2">
              <button
                onClick={() => {
                  setOrderReceipt(null);
                  setActiveTab('portfolio');
                }}
                className="py-3 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-zinc-950 font-black font-mono text-xs transition active:scale-95 shadow-lg flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Briefcase className="w-4 h-4" />
                <span>View Portfolio</span>
              </button>
              <button
                onClick={() => setOrderReceipt(null)}
                className="py-3 px-4 rounded-xl bg-zinc-900 hover:bg-zinc-800 text-zinc-300 hover:text-white font-bold font-mono text-xs transition border border-zinc-800 cursor-pointer"
              >
                <span>Continue</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Mobile Bottom Navigation Bar (5 Primary Sections + More Drawer) */}
      <MobileNav
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        onOpenMore={() => setIsMoreModalOpen(true)}
        opportunitiesCount={opportunities.length}
        watchlistCount={watchlist.length}
        positionsCount={isOwner ? (portfolio?.open_positions_count || 0) : (memberPortfolio?.positions?.length || 0)}
      />

      {/* Toast Alert */}
      {toastMessage && (
        <div className="fixed bottom-20 sm:bottom-6 right-4 sm:right-6 z-50 animate-in slide-in-from-bottom duration-300">
          <div
            className={`px-4 py-3 rounded-2xl shadow-2xl border flex items-center gap-3 font-mono text-xs backdrop-blur-xl ${
              toastMessage.type === 'warn'
                ? 'bg-rose-950/90 border-rose-700/80 text-rose-200'
                : toastMessage.type === 'success'
                ? 'bg-emerald-950/90 border-emerald-700/80 text-emerald-200'
                : 'bg-zinc-900/90 border-zinc-700/80 text-zinc-200'
            }`}
          >
            {toastMessage.type === 'warn' ? (
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            )}
            <span>{toastMessage.text}</span>
          </div>
        </div>
      )}

      <nav aria-label="Main navigation" className="hidden border-b border-zinc-800/80 bg-[#0b1114] px-6 sm:block">
        <div className="mx-auto flex max-w-7xl items-center gap-1 py-2">
          {([
            { id: 'decision', label: 'Find bets', icon: Compass, count: 0 },
            { id: 'portfolio', label: 'My bets', icon: Briefcase, count: isOwner ? portfolio?.open_positions_count || 0 : memberPortfolio?.positions?.length || 0 },
            { id: 'watchlist', label: 'Saved', icon: Star, count: watchlist.length },
          ] as const).map(tab => <button type="button" key={tab.id} aria-current={activeTab === tab.id ? 'page' : undefined} aria-label={tab.label} onClick={() => setActiveTab(tab.id)} className={`flex min-h-12 items-center gap-2 rounded-xl px-5 text-sm font-semibold ${activeTab === tab.id ? 'bg-emerald-400/10 text-emerald-300' : 'text-zinc-400 hover:bg-zinc-800 hover:text-white'}`}><tab.icon className="h-4 w-4" />{tab.label}{tab.count > 0 && <span aria-hidden="true" className="rounded-md bg-zinc-800 px-1.5 text-[11px] text-zinc-400">{tab.count}</span>}</button>)}
          <button type="button" onClick={() => setIsMoreModalOpen(true)} className="ml-auto min-h-12 rounded-xl px-5 text-sm text-zinc-400 hover:bg-zinc-800 hover:text-white">More</button>
        </div>
      </nav>

      {/* Main Workspace Body */}
      <main className="flex-1 p-3.5 sm:p-6 max-w-7xl w-full mx-auto space-y-6 pb-28 sm:pb-16 relative z-10">
        {watchlistError && <p role="alert" className="rounded-xl border border-amber-700 bg-amber-950/25 p-3 text-sm text-amber-200">{watchlistError}</p>}
        {activeTab === 'decision' && <MarketOverview refreshRevision={refreshRevision} markets={markets} opportunities={opportunities} refreshing={isRefreshing} onRefresh={refreshAll} onWeather={() => setActiveTab("domains")} onBrowse={() => setActiveTab("markets")} watchlist={watchlistActions} /> }

        {activeTab === 'markets' && <ResearchTerminal key="discover" initial="discover" watchlist={watchlistActions} />}

        {activeTab === 'watchlist' && (
          <>
          {watchlistLoading && <p role="status" className="text-sm text-zinc-400">Loading your saved watchlist…</p>}
          {watchlistSelection && <MarketReviewPanel key={watchlistSelection.ticker} refreshRevision={refreshRevision} market={markets.find(m => m.ticker === watchlistSelection.ticker) || watchlistSelection} opportunity={opportunities.find(o => o.ticker === watchlistSelection.ticker)} onClose={() => setWatchlistSelection(null)} />}
          <WatchlistView
            watchlist={watchlist}
            markets={markets}
            opportunities={opportunities}
            onToggleWatchlist={toggleWatchlist}
            onFindBets={() => setActiveTab("decision")}
            loading={watchlistLoading}
            onSelectMarket={setWatchlistSelection}
            readOnly={!isOwner}
          />
          </>
        )}

        {activeTab === 'domains' && (
          <ResearchTerminal key="weather" initial="weather" watchlist={watchlistActions} />
        )}

        {activeTab === 'agents' && (
          <AgentCommandCenter agents={agents} onOpenWeather={() => {setActiveTab("domains"); setTimeout(() => document.getElementById("mt-audit")?.scrollIntoView({behavior:"smooth"}), 100);}} />
        )}

        {activeTab === 'portfolio' && (
          isOwner ? <PortfolioView 
            portfolio={portfolio}
            markets={markets}
            loading={isRefreshing}
            onRefresh={() => void refreshAll()}
            onOpenSettings={handleOpenAccount}
          /> : <MemberPortfolioView
            connected={isKalshiConnected}
            portfolio={memberPortfolio}
            markets={markets}
            onConnect={handleOpenAccount}
            onRefresh={() => void refreshAll()}
            loading={isRefreshing}
          />
        )}

        {activeTab === 'feeds' && (
          <FeedHealthView 
            feeds={feeds} 
            onRefresh={refreshAll}
            isRefreshing={isRefreshing}
          />
        )}

        {activeTab === 'calibration' && (
          <CalibrationView report={calibration} />
        )}
      </main>
    </div>
  );
};

export default App;