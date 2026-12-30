import { useExitBooks } from './useWeatherExits';
import { positionOffset } from '../positionOffset';
import { priceExit } from '../weatherExit';
import type { Market, PortfolioSummary } from '../types';
import { heldSettlement, holdingClosed, holdingSnapshot } from '../holdingMath';
import { heldWeather, minuteHistoryCount } from '../weatherBoard';
import { useTick, useWeatherOddsMany } from '../weatherOddsStore';
import { isWeatherTicker } from '../weatheredge';
import { holdingDisplay, portfolioNumber } from './portfolioDisplay';

// One subscription per city and day. Project each position once so the table,
// total and detail card change together, even when a bid disappears.
export function usePortfolioHoldings(account: PortfolioSummary | null, markets: Market[]) {
  useTick(5000);
  const now = Date.now();
  const positions = account?.positions.filter(p => portfolioNumber(p.contracts) !== 0).map(position => {
    const bet = { ...holdingDisplay(position, markets), close_time: position.close_time };
    const market = markets.find(m => m.ticker === bet.ticker);
    const closed = holdingClosed(bet.status, bet.closeTime?.toISOString(), now);
    return { bet, market, closed };
  }) ?? [];
  const books = useExitBooks(positions.filter(p => !p.closed && p.bet.ticker).map(p => p.bet.ticker));
  const oddsFor = useWeatherOddsMany(positions.filter(p => !p.closed).map(p => p.bet.ticker));
  return positions.map(({ bet, market, closed }) => {
    const ticker = bet.ticker;
    const weather = isWeatherTicker(ticker) || /weather|climate/i.test(market?.category || '');
    const odds = closed ? null : oddsFor(ticker, market);
    const data = odds?.data;
    // An explicit closure from the depth route overrides a still-open forecast.
    // Missing depth alone does not invalidate the settlement estimate.
    const quoted = books.get(ticker);
    const snapshot = holdingSnapshot({ ticker, weather: !!odds, data, error: odds?.error,
      market: quoted === 'closed' && !closed ? { ticker, status:'closed' } : market, now });
    const forecast = data && (snapshot.state === 'quoted' || snapshot.state === 'unavailable')
      ? heldWeather(ticker, data, now) : null;
    const settlement = odds ? heldSettlement({ ...bet, verifiedAt: account.verified_at },
      forecast?.yes ?? snapshot.modelYes, now) : null;
    const row = data?.contracts.find((c: {ticker:string}) => c.ticker === ticker);
    const source = forecast?.source === 'Day-ahead'
      ? (minuteHistoryCount(data) ? 'MinuteTemp history' : 'Public forecast')
      : forecast?.source ?? (settlement ? 'Validated forecast' : null);
    const ended = closed || quoted === 'closed' || ['closed','pending_settlement'].includes(snapshot.state);
    const book = quoted === 'closed' ? null : quoted;
    const uncertain = !Array.isArray(account.resting_orders) || account.resting_orders_complete === false ||
      (account.orders_complete === false && !account.resting_orders_complete) ||
      positions.filter(p => p.bet.ticker === ticker).length !== 1;
    const event = /^(KXHIGH[A-Z]+-\d{2}[A-Z]{3}\d{2})-/.exec(ticker)?.[0];
    const resting = uncertain || account.resting_orders.some(o => !o?.ticker || o.ticker === ticker ||
      (event && o.ticker.startsWith(event)));
    const position = { ...bet, verifiedAt:account.verified_at };
    const exit = priceExit(position, book, now, ended, resting);
    const offset = positionOffset(position, book, now, ended, resting);
    return { bet, market, position, book, resting, closed:ended, weather, odds, now, snapshot, forecast, settlement, row, source, exit, offset };
  });
}

export type PortfolioHolding = ReturnType<typeof usePortfolioHoldings>[number];
