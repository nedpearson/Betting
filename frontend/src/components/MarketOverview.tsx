import React, { useEffect, useMemo, useState } from 'react';
import { ArrowRight, CloudSun, Search } from 'lucide-react';
import type { Market, Opportunity, WatchlistActions } from '../types';
import { MarketReviewPanel } from './MarketReviewPanel';
import { MarketCard } from './MarketCard';
import { liveRank, useWeatherOddsMany } from '../weatherOddsStore';
import { eligibleModelReview, marketCategory, marketStatus, weatherCityLabel } from '../marketPresentation';

export function MarketOverview({ markets, opportunities = [], refreshRevision = 0, refreshing, onRefresh, onWeather, onBrowse, watchlist, voiceFilter }: {
  markets: Market[]; opportunities?: Opportunity[]; refreshRevision?: number; refreshing: boolean; onRefresh: () => void; onWeather: () => void; onBrowse?: () => void; watchlist: WatchlistActions; voiceFilter?: { query: string; category: string; nonce: number } | null;
}) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('All');
  const [limit, setLimit] = useState(9);
  const [selected, setSelected] = useState<Market | null>(null);
  const [reviewNonce, setReviewNonce] = useState(0);
  const categories = useMemo(() => ['All', ...Array.from(new Set(markets.map(marketCategory))).sort((a, b) => (a === 'Weather' ? -1 : b === 'Weather' ? 1 : a.localeCompare(b)))], [markets]);
  // Apply a voice search/category the moment it arrives (nonce re-applies repeats).
  useEffect(() => {
    if (!voiceFilter) return;
    setQuery(voiceFilter.query); setCategory(categories.includes(voiceFilter.category) ? voiceFilter.category : 'All'); setLimit(9); setSelected(null);
  }, [voiceFilter]); // eslint-disable-line react-hooks/exhaustive-deps
  const candidates = useMemo(() => new Map(opportunities.map(opp => [opp.ticker, opp])), [opportunities]);
  // Live odds for every weather market in view; ranking re-sorts as they refresh.
  const oddsFor = useWeatherOddsMany(markets.filter(m => marketStatus(m) === 'Open').map(m => m.ticker));
  const rank = (m: Market) => liveRank(m.ticker, oddsFor(m.ticker)?.data);
  const baseRows = useMemo(() => markets.filter(m => (category === 'All' || marketCategory(m) === category)
    && `${m.title} ${m.ticker} ${m.yes_sub_title || ''} ${weatherCityLabel(m.ticker) || ''}`.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => Number(marketStatus(b) === 'Open') - Number(marketStatus(a) === 'Open')
      || Number(marketCategory(b) === 'Weather') - Number(marketCategory(a) === 'Weather')
      || Number(Boolean(eligibleModelReview(b, candidates.get(b.ticker)))) - Number(Boolean(eligibleModelReview(a, candidates.get(a.ticker))))
      || (Date.parse(a.close_time || '') || Infinity) - (Date.parse(b.close_time || '') || Infinity)), [markets, category, query, candidates]);
  // Stable re-rank by live odds: value picks, then most-likely brackets, rise within their group.
  const groupOf = (m: Market) => `${marketStatus(m) === 'Open'}|${marketCategory(m) === 'Weather'}`;
  const groupOrder = new Map<string, number>();
  baseRows.forEach(m => { if (!groupOrder.has(groupOf(m))) groupOrder.set(groupOf(m), groupOrder.size); });
  const rows = baseRows.map((m, i) => ({ m, i, g: groupOrder.get(groupOf(m))!, r: rank(m) }))
    .sort((a, b) => a.g - b.g || b.r - a.r || a.i - b.i).map(x => x.m);
  const selectedMarket = selected ? markets.find(m => m.ticker === selected.ticker) || selected : null;
  return <section aria-label="Find bets" className="space-y-5">
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div><h2 className="text-2xl font-semibold tracking-tight text-white sm:text-3xl">Find your next bet</h2><p className="mt-1 text-sm text-zinc-400">Compare the price. Review the details. Open it in Kalshi.</p></div>
      <button type="button" onClick={onWeather} className="flex min-h-11 items-center gap-2 rounded-xl border border-zinc-700 px-3 text-sm text-emerald-200 hover:bg-zinc-800"><CloudSun className="h-4 w-4" />Weather research<ArrowRight className="h-4 w-4" /></button>
    </div>
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
      <label className="relative block min-w-0 sm:max-w-sm sm:flex-1"><span className="sr-only">Search markets</span><Search className="pointer-events-none absolute left-3.5 top-3.5 h-4 w-4 text-zinc-500" /><input value={query} onChange={e => { setQuery(e.target.value); setLimit(9); }} placeholder="Search a city, team or market" className="min-h-11 w-full rounded-xl border border-zinc-800 bg-[#10171a] pl-10 pr-3 text-sm outline-none focus:border-emerald-400" /></label>
      <div aria-label="Market categories" className="flex flex-wrap gap-1.5">{categories.map(c => <button type="button" key={c} aria-pressed={category === c} onClick={() => { setCategory(c); setLimit(9); }} className={`min-h-11 rounded-xl px-3 text-sm transition-colors ${category === c ? 'bg-zinc-100 font-semibold text-zinc-950' : 'text-zinc-400 hover:bg-zinc-800 hover:text-white'}`}>{c}</button>)}</div>
    </div>
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-500"><p>{rows.length} tracked contracts · Quotes are prices, not AI forecasts.</p><button type="button" onClick={onBrowse} className="min-h-9 text-zinc-300 hover:text-white">Browse all markets →</button></div>
    {selectedMarket && <MarketReviewPanel key={selectedMarket.ticker} refreshRevision={refreshRevision} focusNonce={reviewNonce} market={selectedMarket} opportunity={candidates.get(selectedMarket.ticker)} onClose={() => setSelected(null)} />}
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
      {rows.slice(0, limit).map(m => <MarketCard key={m.ticker} market={m} opportunity={candidates.get(m.ticker)} saved={watchlist.isWatchlisted(m.ticker)} saving={watchlist.watchlistLoading} onToggle={() => watchlist.onToggleWatchlist(m.ticker)} onReview={() => { setSelected(m); setReviewNonce(n => n + 1); }} />)}
    </div>
    {!rows.length && <div role="status" className="rounded-2xl border border-zinc-800 bg-[#10171a] p-8 text-center"><p className="text-zinc-300">{refreshing ? 'Loading markets…' : markets.length ? 'No markets match this search.' : 'Markets are unavailable right now.'}</p>{!refreshing && <button type="button" onClick={() => markets.length ? (setCategory('All'), setQuery('')) : onRefresh()} className="mt-3 min-h-11 rounded-xl border border-zinc-700 px-4 text-sm">{markets.length ? 'Clear filters' : 'Try again'}</button>}</div>}
    {rows.length > limit && <div className="text-center"><button type="button" className="min-h-11 rounded-xl border border-zinc-700 px-5 text-sm text-zinc-200 hover:bg-zinc-800" onClick={() => setLimit(n => n + 9)}>Show more markets</button></div>}
    <p className="text-center text-xs leading-relaxed text-zinc-500">Review and place bets in your own Kalshi account. Links open the exact event on Kalshi; each card says which row and side to tap. A winning contract normally pays $1 before fees; settlement rules apply.</p>
  </section>;
}
