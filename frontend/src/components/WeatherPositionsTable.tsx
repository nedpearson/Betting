import { cityForTicker, climateDay, localDay } from '../weatherOdds';
import { OffsetOption } from './OffsetOption';
import { confirmedReview, type Monitor } from './ExitAlerts';
import { PortfolioPlan } from './PortfolioPlan';
import type { PortfolioSummary } from '../types';
import { weatherCityLabel } from '../marketPresentation';
import { pct } from '../oddsReasoning';
import { REFRESH_MS, agoLabel } from '../weatherOddsStore';
import { portfolioCount, resultCents, settlementResult } from './portfolioDisplay';
import type { PortfolioHolding } from './usePortfolioHoldings';
import { holdingMarketUrl, PositionExitGuide, researchWeather } from './PositionExitGuide';
import { disputedDayAhead } from '../weatherBoard';
import { compareExit } from '../weatherExit';
import { useExitReviews } from './useWeatherExits';

const day = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

function positionLabel({ bet, row, odds }: PortfolioHolding) {
  const city = weatherCityLabel(bet.ticker);
  const station = cityForTicker(bet.ticker);
  const climate = station && climateDay(bet.ticker,station);
  const match = /^(KXHIGH[A-Z]+-\d{2}[A-Z]{3}\d{2})-B(-?\d{1,3}\.5)$/.exec(bet.ticker);
  const strike = climate && match && localDay(station,climate.start).event === match[1] ? Number(match[2]) : null;
  const range = strike == null ? null : (strike - .5) + '–' + (strike + .5) + '°F';
  const bracket = row?.strike_type === 'between' && Number.isInteger(row.floor_strike) && Number.isInteger(row.cap_strike)
    ? row.floor_strike + '–' + row.cap_strike + '°F' : row?.label || bet.subtitle || range;
  const date = odds?.data?.climate_day?.start ? Date.parse(odds.data.climate_day.start) : climate?.start;
  return {
    name: city && bracket ? city + ' ' + bracket : bet.title,
    date: Number.isFinite(date) ? day.format(date) : null,
  };
}

function Net({ value }: { value: number }) {
  const cents = resultCents(value);
  const tone = cents > 0 ? 'bg-emerald-400/10 text-emerald-300' : cents < 0 ? 'bg-red-400/10 text-red-300' : 'bg-zinc-800 text-zinc-200';
  return <span className={'inline-flex max-w-full items-center gap-1 rounded-lg px-1.5 py-1 font-semibold sm:gap-2 sm:px-3 ' + tone}>
    <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-current sm:size-2.5" />
    <span className="min-w-0 [overflow-wrap:anywhere]">{settlementResult(value)}</span>
  </span>;
}

function pending(h: PortfolioHolding) {
  if (h.closed || ['closed','pending_settlement'].includes(h.snapshot.state)) return 'Awaiting settlement';
  if (h.odds?.loading) return 'Checking…';
  if (!h.odds) return 'No model';
  if (!h.settlement) return 'Check forecast';
  if (h.bet.fees === null) return 'Fees pending';
  return 'Check account';
}

const amountClass = 'col-span-3 text-sm lg:py-2 lg:pr-3 lg:text-right xl:text-base';
const caption = 'mb-1 block text-[11px] font-normal text-zinc-400 lg:hidden';
const detail = 'mt-1 block text-xs font-normal leading-snug text-zinc-400';
const grid = 'grid grid-cols-6 items-start gap-y-3 p-3 lg:table-row';

function amount(value: number | null, missing = '—') {
  return value === null ? <span className="text-xs text-amber-200">{missing}</span> : <Net value={value} />;
}

function advantage(action: string, gap: number | null) {
  if (gap === null) return 'No buyer for the full position.';
  if (gap < 0.005) return 'Less than 1¢ difference after fees.';
  const more = '$' + (Math.abs(resultCents(gap)) / 100).toFixed(2);
  return action === 'HOLD' ? 'Expected P&L is ' + more + ' higher if you hold.' : 'Estimated P&L is ' + more + ' higher if you sell now.';
}

type Props = { holdings: PortfolioHolding[]; account: PortfolioSummary; monitor:Monitor|null };

export function WeatherPositionsTable(props: Props) {
  // Unmounting cancels the current review and its scheduled follow-ups, and
  // discards any review history when eligibility or the held side changes.
  const eligible = props.holdings.filter(h => h.weather && !researchWeather(h)).map(h => [h.bet.ticker,h.bet.side]);
  return <WeatherTable key={JSON.stringify(eligible)} {...props} />;
}

function WeatherTable({ holdings, account, monitor }: Props) {
  const weather = holdings.filter(h => h.weather);
  const active = (h: PortfolioHolding) => !h.closed && !['closed','pending_settlement'].includes(h.snapshot.state);
  const rows = weather.map(h => {
    const position = { ...h.bet, verifiedAt: account.verified_at };
    const { exit } = h;
    const research = researchWeather(h);
    const choice = research ? null : compareExit(position, exit, h.settlement);
    const data = h.odds?.data;
    const disputed = !h.settlement && active(h) && data ? disputedDayAhead(position.ticker, data, h.now) : null;
    return { ...h, exit, choice, research, scenario: disputed != null, label: positionLabel(h), link: holdingMarketUrl(h) };
  });
  const research = rows.some(h => h.research);
  const inputs = rows.flatMap(h => {
    const input = h.choice?.input;
    return input ? [{ input, conditional:false, label: [h.label.name, h.label.date].filter(Boolean).join(' · ') }] : [];
  });
  const astra = useExitReviews(inputs);
  const labels = new Map(rows.map(h => [h.bet.ticker, { ...h.label,
    review: h.choice && (confirmedReview(monitor,h.choice.input,h.now) ?? astra.get(h.choice.input)) }]));
  if (!rows.length) return null;
  const complete = account.status === 'verified_live' && account.positions_complete === true &&
    account.positions.length === account.open_positions_count &&
    new Set(holdings.map(h => h.bet.ticker)).size === holdings.length;
  // Preserve fractional cents. Each total needs complete coverage independently.
  function total(values: (number | null)[]) {
    return complete && values.every(v => v !== null) ? values.reduce((sum, n) => sum + n, 0) : null;
  }
  const hold = total(rows.map(h => h.settlement?.expected ?? null));
  const sell = total(rows.map(h => h.exit.pnl));
  const priced = rows.filter(h => h.exit.pnl !== null).length;
  const comparable = rows.filter(h => h.exit.pnl !== null && h.settlement?.expected != null);
  const estimated = rows.filter(h => h.settlement?.expected != null).length;
  return <>
    <PortfolioPlan holdings={holdings} account={account} labels={labels} monitor={monitor}/>
    <section className="min-w-0 rounded-2xl border border-zinc-800 bg-zinc-900/50 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center justify-between gap-3 px-3 py-3 sm:px-5 sm:py-4">
      <div>
        <h3 className="text-base font-semibold tracking-tight sm:text-lg">Your live weather positions</h3>
        <span className="text-xs text-zinc-400">Forecasts and bids refresh every {REFRESH_MS / 1000}s · Both P&amp;Ls include fees</span>
      </div>
      {(inputs.length > 0 || astra.running) && <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="rounded-lg border border-sky-300/40 bg-sky-300/10 px-3 py-2 text-sm font-semibold text-sky-200 hover:bg-sky-300/20 disabled:opacity-50"
          disabled={!astra.running && !astra.count} onClick={astra.running ? astra.stop : astra.start}>
          {astra.running ? 'Stop Astra' : 'Start Astra · 3 scans'}
        </button>
        <span className="text-xs text-zinc-400">Paid · 90s apart<br/>Up to 12 requests</span>
      </div>}
    </div>
    {research && <p className="px-3 pb-3 text-sm text-amber-200 sm:px-5">
      Research only · Unvalidated forecasts can misprice your positions. Trade guidance and Astra scans are off for those estimates.
    </p>}
    {astra.notice && <p role="status" className="px-3 pb-3 text-xs text-sky-200 sm:px-5">{astra.notice}</p>}
    <table aria-label="Your live weather positions" className="block w-full table-fixed text-sm leading-snug tabular-nums lg:table xl:text-base">
      <thead className="border-y border-zinc-800 bg-black/15 text-left text-xs text-zinc-300 max-lg:sr-only xl:text-sm">
        <tr>
          <th scope="col" className="w-[22%] py-3 pl-5 font-medium">Weather bet</th>
          <th scope="col" className="w-[7%] px-1 text-center font-medium">Your side</th>
          <th scope="col" className="w-[11%] px-1 text-center font-medium">Model chance</th>
          <th scope="col" className="w-[15%] pr-3 text-right font-medium">Modeled settlement P&amp;L</th>
          <th scope="col" className="w-[17%] pr-3 text-right font-medium">P&amp;L at bids</th>
          <th scope="col" className="px-3 font-medium">Status and liquidity</th>
        </tr>
      </thead>
      <tbody className="block divide-y divide-zinc-800 border-t border-zinc-800 lg:table-row-group">
        {rows.map((h, i) => {
          const { link, label } = h;
          const { settlement, bet, exit, choice } = h;
          const review = labels.get(bet.ticker)?.review;
          const partial = 'available' in exit && exit.available > 0;
          return <tr key={bet.ticker + '-' + i} className={grid + (link ? ' cursor-pointer hover:bg-sky-300/5' : '')}
            onClick={e => {
              if (!link || (e.target as Element).closest('a,details,button') || window.getSelection()?.toString()) return;
              window.open(link, '_blank', 'noopener,noreferrer');
            }}>
            <th scope="row" className="col-span-3 text-left font-medium lg:py-3 lg:pl-5">
              {link ? <a href={link} target="_blank" rel="noopener noreferrer" aria-label={'Open ' + label.name + ' ' + (label.date || bet.ticker) + ' on Kalshi'}
                className="text-sky-200 underline decoration-sky-300/40 underline-offset-4 hover:text-white">{label.name} <span aria-hidden="true">↗</span></a> : label.name}
              <span className={detail}>{[label.date, h.source].filter(Boolean).join(' · ')}</span>
            </th>
            <td className="text-center font-semibold text-zinc-200 max-lg:before:mb-1 max-lg:before:block max-lg:before:text-[11px] max-lg:before:font-normal max-lg:before:text-zinc-400 max-lg:before:content-['Side']">{bet.side?.toUpperCase() ?? '—'}</td>
            <td className="col-span-2 text-center font-medium max-lg:before:mb-1 max-lg:before:block max-lg:before:text-[11px] max-lg:before:font-normal max-lg:before:text-zinc-400 max-lg:before:content-['Model_chance']">{settlement ? pct(settlement.chance) : '—'}</td>
            <td className={amountClass}>
              <span className={caption}>Modeled settlement</span>
              {amount(settlement?.expected ?? null, pending(h))}
            </td>
            <td className={amountClass}>
              <span className={caption}>P&amp;L at bids</span>
              {amount(exit.pnl, exit.reason)}
              {'proceeds' in exit && <span className={detail}>{(exit.average * 100).toFixed(2)}¢ avg · ${(resultCents(exit.fee) / 100).toFixed(2)} fee</span>}
              {partial && <span className={detail}>Only {portfolioCount(exit.available)} of {portfolioCount(bet.contracts)}</span>}
              {exit.at && <span className="block text-[11px] text-zinc-400">{agoLabel(exit.at, h.now)}</span>}
            </td>
            <td className="col-span-6 text-xs text-zinc-300 lg:px-3 lg:py-3 xl:text-sm">
              {choice ? <>
                <span className={'font-bold tracking-wide ' + (choice.action === 'SELL' ? 'text-orange-200' : 'text-sky-200')}>{review?.action ?? choice.action}</span>
                <span className="ml-2 text-xs text-zinc-400">{review ? 'Astra · ' + agoLabel(review.at,h.now) : 'Model'}</span>
                <span className="mt-0.5 block">{review && choice.advantage === null ? review.why : advantage(choice.action, choice.advantage)}</span>
                {review && choice.advantage !== null && <span className={detail}>{review.why}</span>}
              </> : h.scenario ? <span className="text-amber-200">Forecast disputed · Excluded from totals</span>
                : h.research && settlement?.expected != null ? <span className="text-zinc-400">Research only</span>
                : <span className="text-zinc-400">{settlement?.expected == null ? pending(h) : exit.reason}</span>}
              <OffsetOption holding={h} compact />
              <PositionExitGuide holding={h} exit={exit} action={choice?.action ?? null} disputed={!!h.scenario} />
            </td>
          </tr>;
        })}
      </tbody>
      <tfoot className="block rounded-b-xl border-t border-zinc-700 bg-white/[0.035] lg:table-footer-group">
        <tr className={grid}>
          <th scope="row" colSpan={3} className="col-span-6 text-left font-semibold lg:py-4 lg:pl-5">Combined expected P&amp;L</th>
          <td className={amountClass} aria-live="polite"><span className={caption}>Modeled settlement</span>{amount(hold)}</td>
          <td className={amountClass} aria-live="polite"><span className={caption}>P&amp;L at bids</span>{amount(sell)}</td>
          <td className="col-span-6 text-xs text-zinc-300 lg:px-3">
            {!complete ? 'Waiting for a complete position list.' : sell === null ? priced + ' of ' + rows.length + ' fully priced for sale.'
              : hold === null ? estimated + ' of ' + rows.length + ' settlement estimates.' : research ? 'Research only' : advantage(hold >= sell ? 'HOLD' : 'SELL', Math.abs(hold - sell))}
          </td>
        </tr>
      </tfoot>
    </table>
    {complete && sell === null && comparable.length > 0 && <div className="flex flex-wrap items-center gap-3 border-t border-zinc-800 px-3 py-2 text-xs text-zinc-300 sm:px-5">
      <span>For the {comparable.length} of {rows.length} bets with both estimates</span>
      <span>Modeled settlement <Net value={comparable.reduce((n,h) => n + h.settlement.expected, 0)} /></span>
      <span>At bids <Net value={comparable.reduce((n,h) => n + h.exit.pnl, 0)} /></span>
    </div>}
    {astra.history.length > 0 && <details className="border-t border-zinc-800 px-3 py-3 text-sm sm:px-5">
      <summary className="cursor-pointer font-medium text-sky-200">Astra scan history · {astra.history.length} of 3</summary>
      <p className="my-2 text-xs text-zinc-400">Snapshots at scan time. Check current prices above. What-if results assume a disputed forecast is right.</p>
      <div className="grid gap-3 lg:grid-cols-3">
        {astra.history.map(scan => <section key={scan.number} className="rounded-lg border border-zinc-800 bg-zinc-950/40 p-3">
          <h4 className="font-semibold">Scan {scan.number} · {new Date(scan.at).toLocaleTimeString('en-US',{timeZoneName:'short'})}</h4>
          {scan.rows.map(({input, label, action, why, conditional}) =>
            <div key={input.ticker} className="mt-2 border-t border-zinc-800 pt-2 text-xs leading-relaxed">
              <div className="font-semibold">{label} · {input.side}</div>
              <div className={conditional ? 'text-amber-200' : 'text-sky-200'}>{conditional && 'What-if only · '}{action} · {pct(input.win)} vs {input.netBid === null ? 'no full bid' : (input.netBid*100).toFixed(2)+'¢ net'}</div>
              <p className="text-zinc-400">{why}</p>
            </div>)}
        </section>)}
      </div>
    </details>}
    <p className="px-3 py-3 text-xs leading-relaxed text-zinc-400 sm:px-5">
      Settlement P&amp;L uses the model’s estimated payout. Bid P&amp;L uses available prices for the full quantity, less estimated taker fees.
      Fills and fees can change. The combined row requires every position. No orders are placed.
    </p>
    {inputs.length > 0 && <details className="px-3 pb-3 text-xs leading-relaxed text-zinc-400 sm:px-5">
      <summary className="cursor-pointer text-sky-200">How the model and Astra compare your bets</summary>
      <p className="mt-2">The model favors the higher estimated value after fees. HOLD also applies when there are too few bids to exit in full.
        Each result includes realized P&amp;L and fees already paid on that market. Settlement can still result in a loss.</p>
      <p className="mt-1">Astra reviews up to 48 eligible positions per scan. It receives only the ticker, side, modeled win probability and net bid per contract.
        When inputs change or the review expires, the live model takes over. Hiding this page stops future scans.</p>
    </details>}
  </section>
  </>;
}
