import React from 'react';
import { ArrowUpRight, Bookmark, Clock3 } from 'lucide-react';
import type { Market, Opportunity } from '../types';
import { CardOdds } from './CardOdds';
import { weatherLocationLabel, closeLabel, eligibleModelReview, kalshiEventUrl, kalshiTapHint, marketCategory, marketStatus, quoteCents, weatherCityLabel } from '../marketPresentation';
import { useWeatherOdds } from '../weatherOddsStore';
import { weatherResearch } from '../weatherBoard';
import { modelValue } from '../pickQuality';
import { pct, weatherView } from '../oddsReasoning';

interface Props {
  weatherRank?: number;
  market: Market;
  opportunity?: Opportunity;
  saved: boolean;
  saving?: boolean;
  onToggle: () => void;
  onReview: () => void;
}

const compactNum = (x: unknown) => { const n = typeof x === 'string' && x.trim() ? Number(x) : NaN; return Number.isFinite(n) ? new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n) : null; };

function timeLeft(close?: string | null, now = Date.now()): string | null {
  const t = typeof close === 'string' ? Date.parse(close) : NaN;
  if (!Number.isFinite(t)) return null;
  const m = Math.round((t - now) / 60000);
  if (m <= 0) return 'Closed';
  return m < 60 ? `${m}m` : m < 48 * 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.round(m / 1440)}d`;
}

/** Extra market facts: how long it has left, how wide the price gap is, and how active it is. */
function MarketStats({ market }: { market: Market }) {
  const spread = typeof market.spread === 'string' && market.spread.trim() ? Number(market.spread) : NaN;
  const stats = [
    ['Time left', timeLeft(market.close_time)],
    ['Spread', Number.isFinite(spread) ? `${Math.round(spread * 1000) / 10}¢` : null],
    ['24h volume', compactNum(market.volume_24h)],
    ['Open interest', compactNum(market.open_interest)],
  ].filter(([, v]) => v !== null) as [string, string][];
  if (!stats.length) return null;
  return <dl aria-label="Market stats" className="mt-2 grid grid-cols-4 gap-1 rounded-lg bg-zinc-900/60 px-2 py-1.5 text-center">
    {stats.map(([k, v]) => <div key={k} className="min-w-0"><dt className="truncate text-[10px] text-zinc-500">{k}</dt><dd className="text-xs font-semibold tabular-nums text-zinc-200">{v}</dd></div>)}
  </dl>;
}

function fetchedLabel(fetchedAt?: string | null): string {
  const t = typeof fetchedAt === 'string' ? Date.parse(fetchedAt) : NaN;
  if (!Number.isFinite(t)) return 'Quote time unverified · check latest price';
  return `Price fetched ${new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })} · confirm on Kalshi`;
}

export function MarketCard({ market, weatherRank, opportunity, saved, saving, onToggle, onReview }: Props) {
  const model = eligibleModelReview(market, opportunity);
  const status = marketStatus(market);
  const city = weatherCityLabel(market.ticker);
  const odds = useWeatherOdds(market.ticker, market);
  const row = odds?.data?.contracts?.find((c: any) => c.ticker === market.ticker);
  const view = row ? weatherView(row) : null;
  const side = view?.pick;
  const modelSide = model ? model.action === 'BUY_YES' ? 'YES' : 'NO' : null;
  const highlighted = side ?? modelSide;
  // A research lean highlights the quote without setting the Kalshi order side.
  const research = !highlighted && status === 'Open' && !market.is_stale && odds?.data
    ? weatherResearch(market.ticker, odds.data) : null;
  const lean = research?.estimate && !research.estimate.pass ? research.estimate.lean : null;
  const ranked = !!weatherRank && !!lean;
  const accent = lean === 'YES' ? 'border-teal-300/70 ring-1 ring-teal-300/30' : 'border-orange-300/70 ring-1 ring-orange-300/30';
  const destination = kalshiEventUrl(market.ticker, { eventTicker: market.event_ticker, side: highlighted });
  const hint = kalshiTapHint(market.yes_sub_title || row?.label, highlighted);
  const value = model && modelValue(market, model);
  return <article aria-label={market.title} className={`flex min-w-0 flex-col rounded-2xl border bg-[#10171a] p-4 sm:p-5 transition-colors ${highlighted ? 'border-emerald-400/60 ring-1 ring-emerald-400/30 hover:border-emerald-300' : ranked ? accent : 'border-zinc-800 hover:border-zinc-600'}`}>
    <div className="mb-3 flex items-center justify-between gap-2">
      <span className="min-w-0 text-xs font-medium text-zinc-400">{city ? <><span className="font-semibold text-sky-200">📍 {weatherLocationLabel(market.ticker) || city}</span> · </> : ''}{marketCategory(market)}</span>
      <button type="button" aria-label={`${saved ? 'Remove' : 'Add'} ${market.ticker} ${saved ? 'from' : 'to'} watchlist`} aria-pressed={saved} disabled={saving} onClick={onToggle}
        className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl transition-colors disabled:opacity-40 ${saved ? 'bg-emerald-400/10 text-emerald-300' : 'text-zinc-400 hover:bg-zinc-800 hover:text-white'}`}>
        <Bookmark className={`h-5 w-5 ${saved ? 'fill-current' : ''}`} />
      </button>
    </div>
    {ranked && <strong className={'mb-2 self-start rounded-full px-2.5 py-1 text-xs text-slate-950 '+(lean==='YES'?'bg-teal-300':'bg-orange-300')}>
      #{weatherRank} · Top 5 {research?.source==='Day-ahead' ? 'day-ahead' : 'MinuteTemp'}
    </strong>}
    <h3 className="text-lg font-semibold leading-snug text-white">{market.title}</h3>
    {market.yes_sub_title && <p className="mt-1 text-sm text-zinc-400">{market.yes_sub_title}</p>}
    <div className="mt-4 grid grid-cols-2 gap-2" aria-label="Quoted cost per contract">
      {(['YES', 'NO'] as const).map(label => {
        const chosen = highlighted === label;
        const favored = lean === label;
        const tone = favored ? label === 'YES' ? 'bg-teal-300 text-slate-950' : 'bg-orange-300 text-slate-950'
          : chosen ? 'bg-emerald-400/10 text-emerald-200' : 'bg-zinc-800/80 text-zinc-100';
        return <div key={label} data-lean={favored ? label : undefined} aria-label={chosen ? label + ' quote, model pick' : label + ' quote'}
          className={`rounded-xl px-3 py-3 ${tone}`}>
          <span className={`text-xs font-semibold ${favored ? 'text-slate-900' : chosen ? 'text-emerald-300' : 'text-zinc-300'}`}>{label}{chosen ? ' · Pick' : favored && ' · Lean'}</span>
          <strong className="mt-1 block text-2xl font-semibold tabular-nums">{quoteCents(label === 'YES' ? market.yes_ask : market.no_ask)}</strong>
        </div>;
      })}
    </div>
    <p className="mt-2 text-xs text-zinc-500">Quoted ask · before fees</p>
    <MarketStats market={market} />
    <CardOdds ticker={market.ticker} snapshot={market} />
    {model && value && <div className="mt-3 space-y-1 break-words rounded-lg bg-emerald-500/5 px-3 py-2 text-sm text-zinc-200">
      <strong className="text-emerald-300">VALIDATED OPPORTUNITY · {modelSide} · {pct(value.chance)} win chance</strong>
      <p className="break-all">{market.ticker}</p>
      <p>Probability range {pct(value.lower)}–{pct(value.upper)} · {value.size} offered at {quoteCents(model.entry_price)}</p>
      <p>One contract · fee {(100 * value.fee).toFixed(2)}¢ · slippage {(100 * value.slip).toFixed(2)}¢</p>
      <p>Net EV {(100 * value.net).toFixed(2)}¢ · conservative {(100 * value.conservativeNet).toFixed(2)}¢</p>
      <details><summary>Evidence and risks</summary>
        <p>{model.evidence_summary}</p><p>{value.risk}</p>
        <p className="break-all">{model.model} · {value.study}</p>
        <p>Book verified {new Date(value.checked).toLocaleString()}</p>
      </details>
    </div>}
    <div className="mb-4 mt-4 flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400">
      <span className="flex items-center gap-1.5"><Clock3 className="h-3.5 w-3.5" /><span>Closes {closeLabel(market.close_time)}</span></span>
      <span>{status}</span>
    </div>
    <p className={`mb-4 text-xs ${market.is_stale ? 'text-amber-300' : 'text-zinc-500'}`}>{market.is_stale ? 'Stale snapshot · check latest price' : fetchedLabel(market.fetched_at)}</p>
    <div className="mt-auto grid grid-cols-2 gap-2 border-t border-zinc-800 pt-4">
      <button type="button" onClick={onReview} className="min-h-11 rounded-xl bg-emerald-400 px-2 text-sm font-semibold text-zinc-950 transition-colors hover:bg-emerald-300">Review bet</button>
      {destination ? <a href={destination} target="_blank" rel="noopener noreferrer" title={`Opens ${market.yes_sub_title || market.title}${highlighted ? ` · ${highlighted}` : ''} on Kalshi. Contract: ${market.ticker}`} aria-describedby={hint ? `tap-${market.ticker}` : undefined} className="flex min-h-11 items-center justify-center gap-1 rounded-xl border border-zinc-700 px-2 text-sm font-medium text-zinc-200 hover:bg-zinc-800">{highlighted ? `Open ${highlighted} in Kalshi` : 'Open in Kalshi'}<ArrowUpRight className="h-4 w-4 shrink-0" /></a>
        : <button type="button" onClick={onReview} className="min-h-11 rounded-xl border border-zinc-700 px-2 text-sm text-zinc-300">View details</button>}
    </div>
    {destination && hint && <p id={`tap-${market.ticker}`} className={`mt-2 text-center text-xs ${highlighted ? 'font-semibold text-emerald-300' : 'text-zinc-400'}`}>{hint}{highlighted ? ` · ${quoteCents(highlighted === 'YES' ? market.yes_ask : market.no_ask)} · ${pct(value?.chance ?? view?.chance)} chance to win` : ''}</p>}
  </article>;
}
