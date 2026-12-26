import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, CloudSun, Search } from 'lucide-react';
import type { Market, Opportunity, WatchlistActions } from '../types';
import { MarketReviewPanel } from './MarketReviewPanel';
import { MarketCard } from './MarketCard';
import { QuickPicks } from './QuickPicks';
import { WeatherSweep, type AstraWeatherReview } from './WeatherSweep';
import { prioritizePicks } from '../pickPriority';
import { featured } from '../quarterHighlights';
import { ModelAudit } from './ModelAudit';
import { modelValue, weatherValue } from '../pickQuality';
import { CITIES, localDay, minuteCities } from '../weatherOdds';
import { weatherItem, topGaps } from '../weatherBoard';
import { WeatherPicks } from './WeatherPicks';
import { useTick, useWeatherOddsMany } from '../weatherOddsStore';
import { eligibleModelReview, marketCategory, marketStatus, weatherCityLabel } from '../marketPresentation';

export function MarketOverview({ markets: tracked, opportunities = [], likelyWinners = [], refreshRevision = 0, refreshing, onRefresh, onWeather, onBrowse, watchlist, voiceFilter }: {
  markets: Market[]; opportunities?: Opportunity[]; likelyWinners?: Opportunity[]; refreshRevision?: number; refreshing: boolean; onRefresh: () => void; onWeather?: () => void; onBrowse?: (quick?: boolean) => void; watchlist: WatchlistActions; voiceFilter?: { query: string; category: string; nonce: number } | null;
}) {
  // Expire price checks even if the next fetch stalls.
  useTick(5000);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('All');
  const [likelyOnly, setLikelyOnly] = useState(false);
  const [limit, setLimit] = useState(9);
  const [selected, setSelected] = useState<Market | null>(null);
  const [reviews, setReviews] = useState<Record<string,AstraWeatherReview>>({});
  const sweep = useRef<HTMLDivElement>(null);
  const openScans = () => {
    const panel = sweep.current?.querySelector('details');
    if (panel) {
      panel.open = true;
      panel.scrollIntoView({block:'center'});
      panel.querySelector('summary')?.focus({preventScroll:true});
    }
  };
  const [reviewNonce, setReviewNonce] = useState(0);
  const pointerInCards = useRef(false);
  const focusInCards = useRef(false);
  const [heldCards, setHeldCards] = useState<{ scope: string; markets: Market[] } | null>(null);
  const [quick, setQuick] = useState<Market[]>([]);
  const ownerBoard = !!onBrowse;
  const trackedMarkets = useMemo(() => {
    if (!quick.length || !ownerBoard) return tracked;
    const ids = new Set(quick.map(m => m.ticker));
    return [...quick, ...tracked.filter(m => !ids.has(m.ticker))];
  }, [tracked, quick, ownerBoard]);
  // Subscribe by station even if the main market page skipped a city. Share
  // the normal refresh cache. Never overwrite a tracked quote to hide drift.
  const stationEvents = ownerBoard ? minuteCities.map(key => localDay(CITIES[key], Date.now()).event) : [];
  const oddsFor = useWeatherOddsMany([...stationEvents, ...trackedMarkets.filter(m => marketStatus(m) === 'Open').map(m => m.ticker)]);
  const trackedIds = new Set(trackedMarkets.map(m => m.ticker));
  const stationChecks = stationEvents.map(event => {
    const odds = oddsFor(event), data = odds?.data;
    const status = odds?.loading ? 'checking' : !data || odds?.error ? 'unavailable'
      : data.partition === 'conflict' || data.model.minute_high_conflict || data.model.public_high_conflict ? 'conflict'
      : data.model.readings !== 'minuteTemp' ? 'no current high'
      : data.partition !== 'clear' || data.minute_board?.markets?.length !== 6 ? 'unverified'
      : !(Date.now() - Date.parse(data.quotes_fetched_at) < 90000) ? 'stale'
      : '6 brackets';
    return {event, status, rows:data?.minute_board?.markets};
  });
  const extra = stationChecks.flatMap(({event,status,rows}) => {
    if (status !== '6 brackets' || !Array.isArray(rows)) return [];
    return rows.filter(m => m?.event_ticker === event && typeof m.ticker === 'string' &&
      m.ticker.startsWith(event+'-') && !trackedIds.has(m.ticker));
  });
  const markets = extra.length ? [...trackedMarkets, ...extra] : trackedMarkets;
  const categories = useMemo(() => ['All', ...Array.from(new Set(markets.map(marketCategory))).sort((a, b) => (a === 'Weather' ? -1 : b === 'Weather' ? 1 : a.localeCompare(b)))], [markets]);
  // Apply a voice search/category the moment it arrives (nonce re-applies repeats).
  useEffect(() => {
    if (!voiceFilter) return;
    setQuery(voiceFilter.query); setCategory(categories.includes(voiceFilter.category) ? voiceFilter.category : 'All'); setLimit(9); setLikelyOnly(false); setSelected(null);
  }, [voiceFilter]); // eslint-disable-line react-hooks/exhaustive-deps
  const standard = useMemo(() => new Map(opportunities.map(opp => [opp.ticker, opp])), [opportunities]);
  const candidates = useMemo(() => {
    const map = new Map(standard);
    for (const opp of likelyWinners) {
      if (['BUY_YES','BUY_NO'].includes(opp.action) && (!map.has(opp.ticker) || (opp.validation?.status === 'validated' && map.get(opp.ticker)?.validation?.status !== 'validated'))) map.set(opp.ticker, opp);
    }
    return map;
  }, [standard, likelyWinners]);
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
  const ranked = baseRows.map((m, i) => {
    const odds = oddsFor(m.ticker, m);
    const contract = odds?.data?.contracts.find((c: any) => c.ticker === m.ticker);
    const model = eligibleModelReview(m, candidates.get(m.ticker));
    const value = model ? modelValue(m, model) : weatherValue(contract);
    const weather = weatherItem(m, odds?.data, odds?.loading);
    return { m, i, g: groupOrder.get(groupOf(m))!, weather, r: weather?.rank ?? 0, value, loading: odds?.loading };
  });
  const anyQualified = ranked.some(x => x.value);
  const winners = ranked.filter(x => x.value?.likelyWinner);
  const showQuick = !likelyOnly && !selected && category === 'All' && !query.trim();
  const weatherItems = ranked.flatMap(x => x.weather ? [x.weather] : []);
  // A city search should not limit the cross-station ranking in Bet details.
  const leaderPool = query.trim() ? markets.flatMap(m => {
    if (!stationEvents.includes(m.ticker.split('-').slice(0,2).join('-'))) return [];
    const item = weatherItem(m, oddsFor(m.ticker,m)?.data);
    return item?.gap ? [item.gap] : [];
  }) : weatherItems.flatMap(i=>i.gap ? [i.gap] : []);
  const leaders = topGaps(leaderPool);
  const review = (m: Market) => { setSelected(m); setReviewNonce(n => n + 1); };
  const needsBooks = [...candidates.keys()].some(t => featured.some(s => t.startsWith(s + '-')));
  const liveRows = prioritizePicks(likelyOnly
    ? winners.sort((a, b) => b.value!.chance - a.value!.chance || b.value!.net - a.value!.net || a.i - b.i)
    : ranked.sort((a, b) => Number(!!b.value) - Number(!!a.value) || a.g - b.g || b.r - a.r || a.i - b.i), Date.now()).map(x => x.m);
  // Keep the contract under the pointer/focus in place while quotes and ranks refresh.
  // Current data still updates; a temporarily removed market is visibly stale, not replaced.
  const cardScope = JSON.stringify([query, category, likelyOnly]);
  const held = heldCards?.scope === cardScope ? heldCards.markets : null;
  const currentByTicker = new Map(baseRows.map(m => [m.ticker, m]));
  const heldTickers = new Set(held?.map(m => m.ticker));
  const rows = held ? [...held.map(m => currentByTicker.get(m.ticker) || { ...m, status: 'unknown', is_stale: true }), ...liveRows.filter(m => !heldTickers.has(m.ticker))] : liveRows;
  const holdCards = () => setHeldCards(current => current?.scope === cardScope ? current : { scope: cardScope, markets: rows });
  const releaseCards = () => { if (!pointerInCards.current && !focusInCards.current) setHeldCards(null); };
  const checking = ranked.some(x => x.loading && marketStatus(x.m) === 'Open');
  const selectedMarket = selected ? (likelyOnly ? rows : markets).find(m => m.ticker === selected.ticker) : null;
  return <section aria-label="Find bets" className="space-y-5">
    {onBrowse && (showQuick || needsBooks) && <div hidden={!showQuick}>
      <QuickPicks candidates={candidates} onQualified={setQuick} browse={() => onBrowse(true)}/>
    </div>}
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div><h2 className="text-2xl font-semibold tracking-tight text-white sm:text-3xl">Find your next bet</h2><p className="mt-1 text-sm text-zinc-400">{category === 'Weather' ? 'Review daily highs by city, date and temperature range.' : '15-minute picks get priority within 1¢ of the best remaining conservative gap, starting at 3¢ after costs.'}</p></div>
      {onWeather && <button type="button" onClick={onWeather} className="flex min-h-11 items-center gap-2 rounded-xl border border-zinc-700 px-3 text-sm text-emerald-200 hover:bg-zinc-800"><CloudSun className="h-4 w-4" />Weather research<ArrowRight className="h-4 w-4" /></button>}
    </div>
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
      <label className="relative block min-w-0 sm:max-w-sm sm:flex-1"><span className="sr-only">Search markets</span><Search className="pointer-events-none absolute left-3.5 top-3.5 h-4 w-4 text-zinc-500" /><input value={query} onChange={e => { setQuery(e.target.value); setLimit(9); }} placeholder="Search a city, team or market" className="min-h-11 w-full rounded-xl border border-zinc-800 bg-[#10171a] pl-10 pr-3 text-sm outline-none focus:border-emerald-400" /></label>
      <div aria-label="Market categories" className="flex flex-wrap gap-1.5">{categories.map(c => <button type="button" key={c} aria-pressed={category === c} onClick={() => { setCategory(c); setLimit(9); }} className={`min-h-11 rounded-xl px-3 text-sm transition-colors ${category === c ? 'bg-zinc-100 font-semibold text-zinc-950' : 'text-zinc-400 hover:bg-zinc-800 hover:text-white'}`}>{c}</button>)}</div>
    </div>
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <button type="button" aria-pressed={likelyOnly} onClick={() => { setLikelyOnly(!likelyOnly); setLimit(9); setSelected(null); }}
        className={`min-h-11 rounded-xl border px-4 text-sm font-semibold ${likelyOnly ? 'border-white bg-white text-zinc-950' : 'border-zinc-600 text-zinc-200 hover:bg-zinc-800'}`}>
        Likely winners only · {winners.length}
      </button>
      <p className="max-w-2xl flex-1 basis-64 text-xs leading-relaxed text-zinc-400">
        <strong role="status" className={anyQualified ? 'text-emerald-300' : 'text-zinc-200'}>{anyQualified ? 'VALIDATED OPPORTUNITY' : leaders.length && !likelyOnly ? 'LIVE WEATHER RESEARCH' : 'NO QUALIFIED OPPORTUNITY'}</strong>
        {anyQualified ? ' · The filter also requires a win probability over 50%.' : leaders.length && !likelyOnly ? ' · Weather leans are ranked by estimated edge after costs. Only validated picks enter the likely winners filter.' : ' · RESEARCH ONLY · No model in this view has cleared all evidence, price and risk checks.'}
      </p>
    </div>
    {likelyOnly && !winners.length && weatherItems.length > 0 && <button type="button" className="min-h-11 text-sm font-semibold text-sky-200" onClick={() => setLikelyOnly(false)}>Show weather comparisons</button>}
    {!likelyOnly && <WeatherPicks items={weatherItems} review={review} stations={(category === 'All' || category === 'Weather') && !query.trim() ? stationChecks : []}/>}
    {ownerBoard && onWeather && <div ref={sweep} hidden={likelyOnly || (category !== 'All' && category !== 'Weather')}><WeatherSweep onReviews={setReviews} visible={!likelyOnly && (category === 'All' || category === 'Weather')}/></div>}
    <ModelAudit owner={ownerBoard} />
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-500"><p>{rows.length} tracked contracts · Quotes are prices, not AI forecasts.</p>{onBrowse && <button type="button" onClick={() => onBrowse()} className="min-h-9 text-zinc-300 hover:text-white">Browse all markets →</button>}</div>
    {selectedMarket && <MarketReviewPanel highlights={ownerBoard && !likelyOnly && (category === 'All' || category === 'Weather')
      ? {leaders,review,astra:reviews[selectedMarket.ticker],openScans:onWeather ? openScans : undefined} : undefined} client={!onWeather} key={selectedMarket.ticker} refreshRevision={refreshRevision} focusNonce={reviewNonce} market={selectedMarket} opportunity={candidates.get(selectedMarket.ticker)} onClose={() => setSelected(null)} />}
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3"
      onPointerEnter={() => { pointerInCards.current = true; holdCards(); }}
      onPointerLeave={() => { pointerInCards.current = false; releaseCards(); }}
      onFocusCapture={() => { focusInCards.current = true; holdCards(); }}
      onBlurCapture={event => { if (!event.currentTarget.contains(event.relatedTarget)) { focusInCards.current = false; releaseCards(); } }}>
      {rows.slice(0, limit).map(m => <MarketCard weatherRank={leaders.findIndex(g=>g.ticker===m.ticker)+1} key={m.ticker} market={m} opportunity={candidates.get(m.ticker)} saved={watchlist.isWatchlisted(m.ticker)} saving={watchlist.watchlistLoading} onToggle={() => watchlist.onToggleWatchlist(m.ticker)} onReview={() => review(m)} />)}
    </div>
    {!rows.length && <div role="status" className="rounded-2xl border border-zinc-800 bg-[#10171a] p-8 text-center"><p className="text-zinc-300">{refreshing || (likelyOnly && checking) ? 'Loading markets…' : likelyOnly && baseRows.length ? 'No fresh picks meet both the win chance and price checks.' : markets.length ? 'No markets match this search.' : 'Markets are unavailable right now.'}</p>{!refreshing && <button type="button" onClick={() => markets.length ? (setCategory('All'), setQuery(''), setLikelyOnly(false)) : onRefresh()} className="mt-3 min-h-11 rounded-xl border border-zinc-700 px-4 text-sm">{markets.length ? 'Clear filters' : 'Try again'}</button>}</div>}
    {rows.length > limit && <div className="text-center"><button type="button" className="min-h-11 rounded-xl border border-zinc-700 px-5 text-sm text-zinc-200 hover:bg-zinc-800" onClick={() => setLimit(n => n + 9)}>Show more markets</button></div>}
    <p className="text-center text-xs leading-relaxed text-zinc-500">Links open the exact contract on Kalshi and select the displayed YES or NO pick when available. Confirm the contract, side and current price before placing your bet. A winning contract normally pays $1 before fees; settlement rules apply.</p>
  </section>;
}
