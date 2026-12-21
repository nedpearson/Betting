import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, ChevronRight, Pause, Play, Star, Timer } from 'lucide-react';
import { featured, maxBookAge, quarterBoard, type QuarterFeed, type QuickMarket } from '../quarterHighlights';
import { closeLabel, eligibleModelReview, kalshiEventUrl, quoteCents } from '../marketPresentation';
import { comparable, priceHurdles } from '../quarterHistory';
import { modelValue } from '../pickQuality';
import { quoteNumber } from '../quoteMath';
import type { Market, Opportunity } from '../types';
import { AstraReview } from './AstraReview';
import { ContractReview } from './ContractReview';
import { QuarterComparison, quarterSummary } from './QuarterComparison';
import { QuarterForecast, quarterForecastEvidence } from './QuarterForecast';
import { QuarterRisk } from './QuarterRisk';
import { useLiveSession, usePage } from './liveSession';

const asset = (series: string) => series.slice(2, -3);
const timeLeft = (s: number) => Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
const percent = (fraction: number) => Number((fraction * 100).toFixed(2)) + '%';

type FeedProps = { candidates: Map<string, Opportunity>; onQualified: (markets: Market[]) => void };
export function QuickPicks({ candidates, browse, onQualified }: FeedProps & { browse: () => void }) {
  const [paused, setPaused] = useState(false);
  const { online, version, now } = useLiveSession();
  return <section aria-label="15-minute highlights" className="min-w-0 rounded-2xl border border-cyan-400/25 bg-linear-to-br from-cyan-950/35 to-[#0c1317] p-3 sm:p-5">
    <div className="mb-2 flex flex-wrap items-center justify-between gap-1">
      <h2 className="flex items-center gap-2 text-xl font-bold tracking-tight text-white sm:text-2xl">
        <Timer className="size-5 text-cyan-300" aria-hidden/>15-minute highlights
      </h2>
      <button type="button" className="flex min-h-11 items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-zinc-300 hover:bg-white/5"
        onClick={() => setPaused(!paused)}>{paused ? <Play size={14}/> : <Pause size={14}/>}{paused ? 'Resume' : 'Pause'}</button>
    </div>
    {paused || !online ? <p role="status" className="text-sm text-zinc-400">{paused ? '15-minute updates paused.' : 'Paused until connected and visible.'}</p>
      : <QuickFeed key={version} now={now} candidates={candidates} onQualified={onQualified}/>}
    <button type="button" className="mt-1 flex min-h-11 items-center gap-1 text-sm font-semibold text-cyan-200 hover:underline" onClick={browse}>
      More 15-minute markets <ChevronRight size={16}/>
    </button>
  </section>;
}

function QuickFeed({ now, candidates, onQualified }: FeedProps & { now: number }) {
  const feed = usePage<QuarterFeed>('/api/markets?view=quarter&series=featured', 2000, maxBookAge, now, 10000);
  const [selection, select] = useState<string | null>(null);
  const { rows, highlight } = quarterBoard(feed.page, Math.max(now, Date.now()));
  // Reuse the exact live books in the cross-category ranking. Never pass a
  // watch favorite into the qualified list or poll a second time for ranking.
  useEffect(() => {
    const matches: Market[] = [];
    for (const row of quarterBoard(feed.page, Date.now()).rows) {
      if (!row || row.seconds <= 30 || row.spread > 3) continue;
      const m = { ...row.market, category: 'Crypto', fetched_at: row.fetched_at, is_stale: false };
      if (eligibleModelReview(m, candidates.get(m.ticker))) matches.push(m);
    }
    if (!matches.length) return;
    onQualified(matches);
    return () => onQualified([]);
  }, [feed.page, candidates, onQualified]);
  const selected = rows.find(row => row && row.market.ticker === selection);
  // Never carry a side, quantity or review over to another interval or through a failed read.
  useEffect(() => { if (selection && !selected) select(null); }, [selection, selected?.market.ticker]);
  if (!feed.page) return <p className="text-sm text-zinc-300" role="status">
    {feed.error ? '15-minute quotes unavailable. ' + feed.error : 'Checking BTC, ETH, SOL and XRP order books…'}
  </p>;
  return <>
    <p className="mb-3 text-xs leading-relaxed text-zinc-300">
      {highlight && <strong className="text-cyan-200">{asset(highlight.series)} · </strong>}
      {highlight ? 'Watch highlight · Smallest spread up to 3¢, then most depth. Final 30s excluded.'
        : 'No watch highlight. Waiting for a two-sided book within 3¢ and over 30 seconds left.'}
    </p>
    <div className="grid grid-cols-2 gap-2 lg:grid-cols-4 sm:gap-3">
      {rows.map((row, i) => row ? <QuickCard key={row.market.ticker} row={row} highlighted={row === highlight}
        candidate={candidates.get(row.market.ticker)} expanded={row === selected}
        onReview={() => select(row === selected ? null : row.market.ticker)}/>
        : <div key={featured[i]} className="rounded-xl border border-zinc-800 bg-zinc-950/35 p-3">
          <strong className="text-zinc-300">{asset(featured[i])}</strong>
          <p className="mt-3 text-xs leading-relaxed text-zinc-400">Waiting for an open window and fresh two-sided quotes.</p>
        </div>)}
    </div>
    <QuarterRisk rows={rows}/>
    <p className="mt-3 text-xs leading-relaxed text-zinc-400">
      Favorites show Kalshi midpoints. They imply no proven edge. Past wins use matched favorites, Nov 23–Dec 20 UTC. Break-even includes estimated fees and 0.5¢ slippage. Asks exclude fees. Checks again 2s after each response. Exchange quote time unknown.
    </p>
    {selected && <QuickReview key={selected.market.ticker} row={selected} onClose={() => select(null)}/>}
  </>;
}

function QuickCard({ row, highlighted, candidate, expanded, onReview }: {
  row: QuickMarket; highlighted: boolean; candidate?: Opportunity; expanded: boolean; onReview: () => void;
}) {
  const { market: m, seconds, series, spread, favorite, midpoint } = row;
  const name = asset(series);
  const live = { ...m, is_stale: false, fetched_at: row.fetched_at };
  const model = eligibleModelReview(live, candidate);
  const gap = model && modelValue(live, model)?.conservativeNet;
  const history = comparable(row);
  const cost = favorite ? priceHurdles(row)?.[favorite].breakEven : null;
  const pick = model ? (model.action === 'BUY_YES' ? 'YES' : 'NO') : null;
  const strength = pick ? Number(model.estimated_probability) : favorite === 'NO' ? 1 - midpoint : favorite ? midpoint : null;
  const link = kalshiEventUrl(m.ticker, { eventTicker: m.event_ticker, side: pick });
  const accent = pick ? 'border-emerald-300 bg-emerald-500/10' : highlighted
    ? 'border-cyan-300/90 bg-cyan-400/10 ring-1 ring-cyan-400/30' : 'border-zinc-700 bg-[#10191d]';
  return <section aria-label={name + ' 15-minute market'} className={'min-w-0 rounded-xl border p-2.5 tabular-nums sm:p-4 ' + accent}>
    <div className="flex flex-wrap items-center justify-between gap-1">
      <h3 className="flex items-center gap-1 text-base font-bold">{name}
        {highlighted && <Star size={14} className="fill-cyan-300 text-cyan-300" aria-label="Watch highlight"/>}
      </h3>
      <time dateTime={m.close_time} aria-label={timeLeft(seconds) + ' remaining'} className={'font-mono text-sm font-semibold ' + (seconds <= 30 ? 'text-amber-300' : 'text-zinc-200')}>{timeLeft(seconds)}</time>
    </div>
    <p className="mt-1 break-words text-xs text-zinc-300">Target {m.strike_type === 'greater_or_equal' && '≥ '}${m.floor_strike.toLocaleString('en-US', {maximumFractionDigits: 10})}</p>
    <div className="mt-3 text-xs font-medium text-zinc-400">{pick ? 'Validated pick' : 'Market favorite'}</div>
    <p className={'text-lg font-semibold ' + (pick ? 'text-emerald-300' : favorite ? 'text-cyan-200' : 'text-zinc-400')}>
      {strength === null ? 'No clear side' : (pick ?? favorite) + ' ' + percent(strength)}
    </p>
    <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-zinc-600" aria-hidden>
      <div className="h-full bg-cyan-300" style={{width: strength === null ? 0 : percent(strength)}}/>
    </div>
    <div className="mt-2 grid grid-cols-2 gap-1 text-xs text-zinc-400">
      <div>YES ask<strong className="block text-base text-white">{quoteCents(m.yes_ask)}</strong></div>
      <div className="text-right">NO ask<strong className="block text-base text-white">{quoteCents(m.no_ask)}</strong></div>
    </div>
    <p className="mt-1 text-xs text-zinc-400">{spread}¢ spread</p>
    {pick && gap != null ? <p className="mt-2 text-xs text-emerald-200">{(100*gap).toFixed(2)}¢ conservative gap after costs</p>
      : cost != null && cost >= 1 ? <p className="mt-2 border-t border-white/10 pt-2 text-xs font-semibold text-amber-200">
        No profit even on a win. Estimated cost meets or exceeds the $1 payout.
      </p> : history && <div className="mt-2 space-y-1 border-t border-white/10 pt-2 text-xs text-zinc-300">
        <p>Break-even <strong>{percent(history.breakEven)}</strong></p>
        <p>{history.count >= 30 && history.days >= 10
          ? 'Past wins ' + percent(history.wins / history.count) + ' (' + history.count + ')'
          : 'Limited history'}</p>
      </div>}
    <div className="mt-2 flex flex-wrap gap-1.5">
      <button type="button" aria-expanded={expanded} onClick={onReview} className="min-h-11 grow rounded-lg bg-cyan-200 px-2 text-sm font-semibold text-zinc-950 hover:bg-cyan-100">
        {expanded ? 'Close' : 'Review'}</button>
      {link && <a href={link} aria-label={'Open ' + name + ' on Kalshi'} title={m.ticker} target="_blank" rel="noopener noreferrer"
        onClick={e => { if (Date.now() >= Date.parse(m.close_time) || Date.now() - Date.parse(row.fetched_at) >= maxBookAge) e.preventDefault(); }}
        className="grid size-11 place-items-center rounded-lg border border-zinc-600 text-zinc-200 hover:bg-zinc-800"><ArrowUpRight size={17}/></a>}
    </div>
  </section>;
}

function QuickReview({ row, onClose }: { row: QuickMarket; onClose: () => void }) {
  const { market: m, fetched_at } = row;
  const history = quarterSummary(row);
  const ref = useRef<HTMLElement>(null);
  useEffect(() => { ref.current?.focus({ preventScroll: true }); ref.current?.scrollIntoView({ block: 'start' }); }, []);
  return <section ref={ref} tabIndex={-1} aria-label="15-minute review" className="mt-4 scroll-mt-24 space-y-2 break-words border-t border-zinc-700 pt-4 text-sm">
    <div className="flex items-start justify-between gap-2"><h3 className="text-lg font-bold">{m.title}</h3>
      <button type="button" onClick={onClose} className="min-h-11 shrink-0 rounded-lg border border-zinc-600 px-3">Close</button></div>
    <p>{m.ticker} · Closes {closeLabel(m.close_time)} · {timeLeft(row.seconds)} left</p>
    <p className="text-xs text-zinc-300">Fetched {new Date(fetched_at).toLocaleTimeString()} · YES bid size {m.yes_bid_size} · YES ask size {m.yes_ask_size}</p>
    <details><summary className="cursor-pointer py-2 text-cyan-200">Settlement rules</summary><p>{m.rules_primary}</p><p>{m.rules_secondary}</p></details>
    <QuarterComparison summary={history}/>
    <QuarterForecast row={row}/>
    <AstraReview title="15-minute risks" input={{ domain: row.series === 'KXBTC15M' ? 'btc' : 'market',
      yesBid: quoteNumber(m.yes_bid), yesAsk: quoteNumber(m.yes_ask), evidence: [
        [m.ticker, m.title, m.open_time, m.close_time, m.strike_type, m.floor_strike].join(' · '),
        m.rules_primary, m.rules_secondary,
        'Kalshi book requested ' + fetched_at + '. Quote issuance time unknown. No independent benchmark feed supplied.',
        quarterForecastEvidence(row),
        history.evidence,
      ] }}/>
    <ContractReview market={m}/>
  </section>;
}
