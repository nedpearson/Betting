import { cityForTicker, climateDay, localDay } from '../weatherOdds';
import { weatherApproved } from '../weatherGuard';
import { isQuarterMarket } from '../pickPriority';
import { isWeatherTicker } from '../weatheredge';
import type { priceExit } from '../weatherExit';
import { portfolioCount, portfolioMoney } from './portfolioDisplay';
import type { PortfolioHolding } from './usePortfolioHoldings';

const cities: Record<string, string> = {
  nyc: 'nyc', chi: 'chicago', lax: 'los-angeles', den: 'denver', mia: 'miami', aus: 'austin',
};

// Link to the exact bracket on the canonical event page. No side, order
// action, price, quantity, or private account information goes in the URL.
function destination({ bet, market, row, odds }: PortfolioHolding) {
  const { ticker } = bet;
  const city = cityForTicker(ticker);
  const day = city && climateDay(ticker, city);
  const match = /^(KXHIGH[A-Z]+-\d{2}[A-Z]{3}\d{2})-(B-?\d{1,3}\.5|T-?\d{1,3})$/.exec(ticker);
  if (!match || !day || !cities[city.key]) return null;
  const { event, dateLabel } = localDay(city, day.start);
  if (event !== match[1] || [market?.ticker, row?.ticker].some(t => t != null && t !== ticker) ||
      [market?.event_ticker, row?.event_ticker, odds?.data?.event].some(e => e != null && e !== event)) return null;
  const url = new URL('https://kalshi.com/markets/' + city.series.toLowerCase() +
    '/highest-temperature-in-' + cities[city.key] + '/' + event.toLowerCase());
  url.searchParams.set('op_market_ticker', ticker);
  const strike = Number(match[2].slice(1));
  // A threshold ticker alone does not identify the direction of the tail.
  const bracket = match[2][0] === 'B' ? (strike - .5) + '–' + (strike + .5) + '°F'
    : row?.strike_type === 'less' && row.cap_strike === strike ? (strike - 1) + '°F or below'
    : row?.strike_type === 'greater' && row.floor_strike === strike ? (strike + 1) + '°F or above'
    : bet.subtitle || ticker;
  return { url: url.href, label: [city.name, dateLabel, bracket].join(' · ') };
}

export function holdingMarketUrl(holding: PortfolioHolding): string | null {
  return destination(holding)?.url ?? null;
}

// A 15-minute ticker is enough even before the market list or book loads.
// Either verified window can also identify a contract with an unmarked ticker.
export function isQuarterHolding({bet,market,book}:PortfolioHolding) {
  return isQuarterMarket(bet) || (!!market && isQuarterMarket(market)) || (!!book && isQuarterMarket(book));
}

// A fresh book verifies liquidity, not the forecast used for advice. Apply
// the same fail-closed rule to the table, detail cards, scenarios and alerts.
export function researchWeather(h: PortfolioHolding) {
  if (!h.weather && !isWeatherTicker(h.bet.ticker)) return false;
  return h.closed || h.resting || !!h.odds?.error || !weatherApproved(h.odds?.data) ||
    h.snapshot?.modelAvailable !== true || !Number.isFinite(h.settlement?.expected);
}

type Props = { holding: PortfolioHolding; exit: ReturnType<typeof priceExit>; action: 'HOLD' | 'SELL' | null; disputed?: boolean };

export function PositionExitGuide({ holding, exit, action, disputed }: Props) {
  const target = destination(holding);
  if (!target) return null;
  const { side, contracts } = holding.bet;
  const held = side?.toUpperCase();
  if (researchWeather(holding)) return <details className="mt-1.5 cursor-auto text-xs leading-relaxed text-zinc-300">
    <summary className="cursor-pointer py-1 font-medium text-sky-200">Contract details</summary>
    <p>{target.label} · {portfolioCount(contracts)} {held} held</p>
    <p>{holding.closed ? 'Trading has closed.' : holding.resting ? 'Open orders or remaining size need verification.'
      : 'Research only. Bid depth and estimated fees can change before a fill.'}</p>
    <a href={target.url} target="_blank" rel="noopener noreferrer" className="inline-block py-1 text-sky-200 underline">Kalshi contract ↗</a>
  </details>;
  const opposite = side === 'Yes' ? 'NO' : 'YES';
  const full = 'proceeds' in exit;
  const depth = 'available' in exit ? exit.available : undefined;
  const ready = (action || disputed) && held && contracts > 0 && !holding.closed && (full || depth != null);
  const available = depth == null ? contracts : Math.min(contracts, depth);
  return <details className="mt-1.5 cursor-auto text-xs leading-relaxed text-zinc-300">
    <summary className="cursor-pointer py-1 font-medium text-sky-200">What to do</summary>
    <div className="mt-1 space-y-2 rounded-lg border border-zinc-700 bg-zinc-950/50 p-2">
      <p className="font-semibold text-zinc-100">{target.label}</p>
      {!ready ? <p>{holding.closed || exit.reason === 'Trading closed' ? 'Trading has closed. Check settlement on Kalshi.'
        : exit.reason === 'Check open order' ? 'Check existing orders and remaining contracts before making any changes.'
        : 'Wait for fresh position, forecast and bid data before acting.'}</p> : <>
        {disputed && <p>The model and market disagree. Wait for a fresh comparison before relying on the forecast.</p>}
        {action === 'HOLD' && <p>Leave your {portfolioCount(contracts)} {held} contracts in place. No order is needed.</p>}
        {depth === 0 ? <p>There are no bids for {held}. Buying {opposite} cannot bypass the missing liquidity. A limit sell can wait for a buyer but may never fill.</p> : <>
          {depth > 0 && <p>Bids cover only {portfolioCount(depth)} contracts. Check the partial proceeds separately.</p>}
          <ol className="list-decimal space-y-1 pl-4">
            <li>{action === 'SELL' ? 'To exit' : 'If you still want to reduce risk'}, confirm this date and bracket. Choose <strong>Sell {held}</strong> on your position.</li>
            <li>Choose contracts and enter up to <strong>{portfolioCount(available)}</strong>. Check open orders and the remaining quantity first. Never round up.</li>
            <li>For an immediate sale, preview the average price. For a limit, set your minimum per contract. Check fees and proceeds{full && <> against the estimated <strong>{portfolioMoney(exit.proceeds)}</strong> net for a full sale</>}. A limit can fill partially or stay open.</li>
          </ol>
          <p>Alternatively, buy {opposite} on this exact bracket only if Kalshi shows it offsets your {held}. Never do both. Exceeding the remaining quantity can reverse your position.</p>
        </>}
      </>}
      <a href={target.url} target="_blank" rel="noopener noreferrer" className="inline-block py-1 font-medium text-sky-200 underline underline-offset-2">Open this contract on Kalshi ↗</a>
    </div>
  </details>;
}
