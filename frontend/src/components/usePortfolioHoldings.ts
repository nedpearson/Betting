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
    const bet = holdingDisplay(position, markets);
    const market = markets.find(m => m.ticker === bet.ticker);
    const closed = holdingClosed(bet.status, bet.closeTime?.toISOString(), now);
    return { bet, market, closed };
  }) ?? [];
  const oddsFor = useWeatherOddsMany(positions.filter(p => !p.closed).map(p => p.bet.ticker));
  return positions.map(({ bet, market, closed }) => {
    const ticker = bet.ticker;
    const weather = isWeatherTicker(ticker) || /weather|climate/i.test(market?.category || '');
    const odds = closed ? null : oddsFor(ticker, market);
    const data = odds?.data;
    const snapshot = holdingSnapshot({ ticker, weather: !!odds, data, error: odds?.error, market, now });
    const forecast = data && (snapshot.state === 'quoted' || snapshot.state === 'unavailable')
      ? heldWeather(ticker, data, now) : null;
    const settlement = odds ? heldSettlement({ ...bet, verifiedAt: account.verified_at },
      forecast?.yes ?? snapshot.modelYes, now) : null;
    const row = data?.contracts.find((c: {ticker:string}) => c.ticker === ticker);
    const source = forecast?.source === 'Day-ahead'
      ? (minuteHistoryCount(data) ? 'MinuteTemp history' : 'Public forecast')
      : forecast?.source ?? (settlement ? 'Validated forecast' : null);
    return { bet, market, closed, weather, odds, now, snapshot, forecast, settlement, row, source };
  });
}

export type PortfolioHolding = ReturnType<typeof usePortfolioHoldings>[number];
