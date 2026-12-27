import React from 'react';
import type { PortfolioHolding } from './usePortfolioHoldings';
import { agoLabel } from '../weatherOddsStore';
import { holdingLive } from '../holdingMath';
import { weatherResearch } from '../weatherBoard';
import { isWeatherTicker } from '../weatheredge';
import { portfolioMoney, portfolioTimestamp, settlementResult as result, resultCents } from './portfolioDisplay';
import { pct } from '../oddsReasoning';

const money = (n: number | null, signed = false) => n === null ? 'Unavailable' : (signed ? (n >= 0 ? '+' : '−') : '') + '$' + Math.abs(n).toFixed(2);
const cents = (n: number | null, signed = false) => n === null ? 'Unavailable' : (signed ? (n >= 0 ? '+' : '−') : '') + Math.abs(Math.round(n * 1000) / 10) + '¢';
const tone = (n: number | null) => n === null ? 'text-zinc-300' : resultCents(n) > 0 ? 'text-emerald-300' : resultCents(n) < 0 ? 'text-rose-300' : 'text-zinc-300';

export function HoldingLive({ holding }: { holding: PortfolioHolding }) {
  const { bet, odds, now, market, snapshot, forecast, settlement, row } = holding;
  const { ticker, side, contracts, cost, payout } = bet;
  const data = odds?.data;
  const live = holdingLive({ side, contracts, cost, payout, ...snapshot });
  const s = side ? side.toUpperCase() : 'your side';
  const research = !settlement && data ? weatherResearch(ticker, data, now) : null;
  const source = forecast?.source === 'MinuteTemp' ? 'MinuteTemp · High so far '+data.minute_board.high_f.toFixed(1)+'°F'
    : forecast?.source === 'Day-ahead' ? 'Day-ahead · '+holding.source
    : forecast?.source === 'NWS' ? 'NWS observations · Public forecast' : 'Validated forecast';
  const observation = forecast?.source === 'MinuteTemp' || forecast?.source === 'NWS'
    ? ' · Reading '+agoLabel(Date.parse(data.model.current.time), now) : '';
  const explanation = odds?.loading ? 'Checking the station forecast and contract…'
    : !odds && isWeatherTicker(ticker) ? 'This contract has no supported daily high forecast.'
    : snapshot.reason || research?.hold || (!side ? 'Kalshi has not confirmed which side you hold.' : snapshot.modelReason);
  const stats: [string, string, string?, string?][] = (settlement || odds?.loading) && snapshot.state !== 'quoted' ? [] : [
    [`Kalshi midpoint ${s}`, cents(live.kalshiChance), undefined, 'Price benchmark; not a win probability'],
    ['Quoted sell price', cents(live.sellPrice), undefined, 'Best bid per contract on your side'],
  ];
  if (stats.length && (!holding.weather || snapshot.state !== 'quoted')) stats.push(
    ['Value at quoted bid', money(live.worthNow), undefined, 'Before fees; available quantity and fill are unverified'],
    ['Quoted value vs paid', money(live.changeIfSold, true), tone(live.changeIfSold), 'Before fees; not realized profit or loss'],
  );
  stats.push(['Avg price paid', cents(live.avgPaid), undefined, live.priceMove === null ? undefined : `Now ${cents(live.sellPrice)} (${cents(live.priceMove, true)})`]);
  if (settlement) {
    if (settlement.expected !== null) stats.push(['Expected payout', money(settlement.chance * payout), undefined, 'Win probability × payout before costs']);
  } else if (!odds?.loading) {
    stats.unshift([`Model estimate ${s}`, live.ourChance === null ? 'Unavailable' : pct(live.ourChance)]);
    stats.splice(5, 0, [`Profit if ${s} wins`, money(live.profitIfWin, true), 'text-emerald-300', 'Payout minus what you paid, before fees']);
    stats.push(['Model expected result', money(live.expected, true), tone(live.expected), 'Before fees']);
  }
  return <div aria-label="Live position data" className="mt-5 rounded-xl border border-zinc-800 bg-zinc-950/40 p-3 sm:p-4">
    <p className={`mb-2 text-xs font-semibold uppercase tracking-wide ${snapshot.state === 'quoted' ? 'text-emerald-300' : 'text-amber-200'}`}>
      {snapshot.state === 'quoted' ? 'Quote checked ' + agoLabel(snapshot.quoteAt ?? 0, now)
        : settlement ? 'No verified sell quote in this feed · See the table for live bids'
        : odds?.loading && snapshot.state === 'unavailable' ? 'Checking weather and prices…'
        : snapshot.state === 'pending_settlement' ? 'Awaiting Kalshi settlement'
        : snapshot.state === 'closed' ? 'Trading closed' : 'Live values unavailable'}
    </p>
    {settlement ? <section aria-label="Weather position estimate" className="mb-4 space-y-3 rounded-xl border border-sky-400/30 bg-sky-400/5 p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-1 text-xs text-sky-200">
        <strong>{data.city.station} · {source}{observation}</strong>
        <span>{forecast ? 'Research estimate' : 'Model estimate'} · {agoLabel(Date.parse(data.retrieved), now)}</span>
      </div>
      {!market?.yes_sub_title && row?.label && <p className="text-sm font-semibold text-slate-100">YES for {row.label} · {data.climate_day.date}</p>}
      {!market?.close_time && row?.close_time && <p className="text-xs text-slate-300">Trading closes {portfolioTimestamp(row.close_time)}</p>}
      <dl className="grid grid-cols-2 gap-2 tabular-nums">
        <div>
          <dt className="text-xs text-slate-300">Model estimate {s}</dt>
          <dd className={'mt-1 text-2xl font-bold '+(side === 'Yes' ? 'text-teal-200' : 'text-orange-200')}>{pct(settlement.chance)}</dd>
          <dd className="text-xs text-slate-400">{side === 'Yes' ? 'NO' : 'YES'} {pct(1-settlement.chance)}</dd>
        </div>
        <div>
          <dt className="text-xs text-slate-300">Expected P&amp;L after fees</dt>
          <dd className={'mt-1 break-words text-2xl font-bold '+tone(settlement.expected)}>{settlement.expected === null ? '—' : result(settlement.expected)}</dd>
          <dd className="text-xs text-slate-400">At settlement</dd>
        </div>
      </dl>
      {settlement.reason ? <p className="text-xs text-amber-200">{settlement.reason}</p> : <>
        <div className="grid grid-cols-2 gap-2 border-t border-sky-300/15 pt-2 text-xs text-slate-300">
          <p>If {s} wins <strong className={tone(settlement.win)}>{result(settlement.win)}</strong></p>
          <p>If {s} loses <strong className={tone(settlement.loss)}>{result(settlement.loss)}</strong></p>
        </div>
        <p className="text-xs leading-relaxed text-slate-400">Includes {portfolioMoney(bet.fees)} in fees and {portfolioMoney(bet.realizedPnl)} realized before fees on this market. Assumes you hold to settlement.</p>
      </>}
    </section> : explanation && <p role="status" className="mb-3 text-xs leading-relaxed text-zinc-400">{explanation}</p>}
    <dl className={`grid grid-cols-2 gap-x-4 gap-y-3 ${settlement ? 'sm:grid-cols-3' : 'sm:grid-cols-4'}`}>
      {stats.map(([label, value, cls, note]) => <div key={label} className="min-w-0">
        <dt className="text-[11px] leading-tight text-zinc-500">{label}</dt>
        <dd className={`mt-0.5 text-base font-semibold tabular-nums ${cls || 'text-zinc-100'}`}>{value}</dd>
        {note && <p className="text-[10px] leading-tight text-zinc-600">{note}</p>}
      </div>)}
    </dl>
  </div>;
}
