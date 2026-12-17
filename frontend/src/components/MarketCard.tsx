import React from 'react';
import { ArrowUpRight, Bookmark, Clock3 } from 'lucide-react';
import type { Market, Opportunity } from '../types';
import { CardOdds } from './CardOdds';
import { closeLabel, eligibleModelReview, kalshiEventUrl, kalshiTapHint, marketCategory, marketStatus, quoteCents, weatherCityLabel } from '../marketPresentation';
import { useWeatherOdds } from '../weatherOddsStore';

interface Props {
  market: Market;
  opportunity?: Opportunity;
  saved: boolean;
  saving?: boolean;
  onToggle: () => void;
  onReview: () => void;
}

function fetchedLabel(fetchedAt?: string | null): string {
  const t = typeof fetchedAt === 'string' ? Date.parse(fetchedAt) : NaN;
  if (!Number.isFinite(t)) return 'Quote time unverified · check latest price';
  return `Price fetched ${new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' })} · confirm on Kalshi`;
}

export function MarketCard({ market, opportunity, saved, saving, onToggle, onReview }: Props) {
  const model = eligibleModelReview(market, opportunity);
  const status = marketStatus(market);
  const city = weatherCityLabel(market.ticker);
  const destination = kalshiEventUrl(market.ticker);
  const odds = useWeatherOdds(market.ticker);
  const row = odds?.data?.contracts?.find((c: any) => c.ticker === market.ticker);
  const side: 'YES' | 'NO' | null = row && row.pick && !row.conflict ? row.pick : null;
  const hint = kalshiTapHint(market.yes_sub_title || row?.label, side);
  return <article aria-label={market.title} className="flex min-w-0 flex-col rounded-2xl border border-zinc-800 bg-[#10171a] p-4 sm:p-5 transition-colors hover:border-zinc-600">
    <div className="mb-3 flex items-center justify-between gap-2">
      <span className="text-xs font-medium text-zinc-400">{city ? `${city} · ` : ''}{marketCategory(market)}</span>
      <button type="button" aria-label={`${saved ? 'Remove' : 'Add'} ${market.ticker} ${saved ? 'from' : 'to'} watchlist`} aria-pressed={saved} disabled={saving} onClick={onToggle}
        className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl transition-colors disabled:opacity-40 ${saved ? 'bg-emerald-400/10 text-emerald-300' : 'text-zinc-400 hover:bg-zinc-800 hover:text-white'}`}>
        <Bookmark className={`h-5 w-5 ${saved ? 'fill-current' : ''}`} />
      </button>
    </div>
    <h3 className="text-lg font-semibold leading-snug text-white">{market.title}</h3>
    {market.yes_sub_title && <p className="mt-1 text-sm text-zinc-400">{market.yes_sub_title}</p>}
    <div className="mt-4 grid grid-cols-2 gap-2" aria-label="Quoted cost per contract">
      <div className="rounded-xl bg-emerald-400/10 px-3 py-3"><span className="text-xs font-semibold text-emerald-300">YES</span><strong className="mt-1 block text-2xl font-semibold tabular-nums text-emerald-200">{quoteCents(market.yes_ask)}</strong></div>
      <div className="rounded-xl bg-zinc-800/80 px-3 py-3"><span className="text-xs font-semibold text-zinc-300">NO</span><strong className="mt-1 block text-2xl font-semibold tabular-nums text-zinc-100">{quoteCents(market.no_ask)}</strong></div>
    </div>
    <p className="mt-2 text-xs text-zinc-500">Quoted ask · before fees</p>
    <CardOdds ticker={market.ticker} />
    {model && <p className="mt-3 rounded-lg bg-emerald-500/5 px-3 py-2 text-sm text-emerald-300">Model estimate (uncertified) · {model.action === 'BUY_YES' ? 'YES' : 'NO'} <span className="text-zinc-400">· review evidence below</span></p>}
    <div className="mb-4 mt-4 flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400">
      <span className="flex items-center gap-1.5"><Clock3 className="h-3.5 w-3.5" /><span>Closes {closeLabel(market.close_time)}</span></span>
      <span>{status}</span>
    </div>
    <p className={`mb-4 text-xs ${market.is_stale ? 'text-amber-300' : 'text-zinc-500'}`}>{market.is_stale ? 'Stale snapshot · check latest price' : fetchedLabel(market.fetched_at)}</p>
    <div className="mt-auto grid grid-cols-2 gap-2 border-t border-zinc-800 pt-4">
      <button type="button" onClick={onReview} className="min-h-11 rounded-xl bg-emerald-400 px-2 text-sm font-semibold text-zinc-950 transition-colors hover:bg-emerald-300">Review bet</button>
      {destination ? <a href={destination} target="_blank" rel="noopener noreferrer" title={hint ? `Opens this exact event (city and date) on Kalshi. ${hint}.` : 'Opens this event on Kalshi. Confirm the exact contract there.'} aria-describedby={hint ? `tap-${market.ticker}` : undefined} className="flex min-h-11 items-center justify-center gap-1 rounded-xl border border-zinc-700 px-2 text-sm font-medium text-zinc-200 hover:bg-zinc-800">Open in Kalshi<ArrowUpRight className="h-4 w-4 shrink-0" /></a>
        : <button type="button" onClick={onReview} className="min-h-11 rounded-xl border border-zinc-700 px-2 text-sm text-zinc-300">View details</button>}
    </div>
    {destination && hint && <p id={`tap-${market.ticker}`} className={`mt-2 text-center text-xs ${side ? 'font-semibold text-emerald-300' : 'text-zinc-400'}`}>{hint}{side ? ` · ${quoteCents(side === 'YES' ? market.yes_ask : market.no_ask)}` : ''}</p>}
  </article>;
}
