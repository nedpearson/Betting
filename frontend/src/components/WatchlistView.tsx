import React, { useState } from 'react';
import { Bookmark, Search } from 'lucide-react';
import type { Market, Opportunity } from '../types';
import { MarketCard } from './MarketCard';

interface WatchlistViewProps {
  watchlist: string[];
  markets: Market[];
  opportunities: Opportunity[];
  onToggleWatchlist: (ticker: string) => void;
  onTrade?: (ticker: string, side: 'yes' | 'no', contracts: number, price: number) => void;
  onSelectMarket: (market: Market) => void;
  onFindBets?: () => void;
  loading?: boolean;
  readOnly?: boolean;
}

export const WatchlistView: React.FC<WatchlistViewProps> = ({ watchlist, markets, opportunities, onToggleWatchlist, onSelectMarket, onFindBets, loading }) => {
  const [query, setQuery] = useState('');
  const rows = watchlist.map(ticker => ({ market: markets.find(m => m.ticker === ticker) || { ticker, title: ticker, status: 'unknown', is_stale: true }, opportunity: opportunities.find(o => o.ticker === ticker) }))
    .filter(({ market }) => `${market.title} ${market.ticker}`.toLowerCase().includes(query.trim().toLowerCase()));
  return <section aria-label="Saved bets" className="space-y-5">
    <div><h2 className="text-2xl font-semibold tracking-tight text-white sm:text-3xl">Saved for later</h2><p className="mt-1 text-sm text-zinc-400">Keep an eye on the bets you’re considering.</p></div>
    {watchlist.length > 0 && <label className="relative block sm:max-w-sm"><span className="sr-only">Search saved bets</span><Search className="absolute left-3.5 top-3.5 h-4 w-4 text-zinc-500" /><input value={query} onChange={e => setQuery(e.target.value)} placeholder="Find a saved market" className="min-h-11 w-full rounded-xl border border-zinc-800 bg-[#10171a] pl-10 pr-3 text-sm focus:border-emerald-400 outline-none" /></label>}
    {!watchlist.length ? <div className="rounded-2xl border border-zinc-800 bg-[#10171a] p-8 sm:p-12 text-center"><Bookmark className="mx-auto h-8 w-8 text-emerald-300" /><h3 className="mt-4 text-lg font-semibold text-white">Your shortlist starts here</h3><p className="mx-auto mt-2 max-w-sm text-sm text-zinc-400">Tap the bookmark on any bet. It’ll stay here so you can check the price and closing time later.</p><button type="button" onClick={onFindBets} className="mt-5 min-h-11 rounded-xl bg-emerald-400 px-5 text-sm font-semibold text-zinc-950">Find bets to save</button></div>
      : rows.length ? <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">{rows.map(({ market, opportunity }) => <MarketCard key={market.ticker} market={market} opportunity={opportunity} saved saving={loading} onToggle={() => onToggleWatchlist(market.ticker)} onReview={() => onSelectMarket(market)} />)}</div>
        : <p className="rounded-2xl border border-zinc-800 p-6 text-sm text-zinc-400">No saved bets match this search.</p>}
  </section>;
};
