import type { PortfolioHolding } from './usePortfolioHoldings';
import { portfolioCount, portfolioMoney, resultCents, settlementResult } from './portfolioDisplay';
import { agoLabel } from '../weatherOddsStore';
import { isQuarterHolding, researchWeather } from './PositionExitGuide';

const cents = (price:number) => Number((100 * price).toFixed(2)) + '¢';

export function OffsetOption({holding:h,compact=false}:{holding:PortfolioHolding;compact?:boolean}) {
  const { bet, offset, settlement, exit } = h;
  const short = isQuarterHolding(h);
  if (short || researchWeather(h)) {
    if (offset.type === 'blocked') return compact ? null :
      <p className="mt-2 text-xs text-zinc-400">Bid depth unavailable · {offset.reason}</p>;
    return <div className="mt-2 text-xs leading-relaxed text-zinc-300">
      {short && <p>15-minute contract · Prices only · Checked {agoLabel(offset.at,h.now)}</p>}
      <p>Bid depth · {portfolioCount(offset.quantity)} {offset.side} contracts · Lowest bid {cents(offset.sellLimit)}</p>
      {(offset.remaining > 0 || !compact) && <p>{cents(offset.avgSell)} avg · {portfolioMoney(offset.fee)} estimated fee · {portfolioMoney(offset.proceeds)} net proceeds</p>}
      {short && offset.pnl !== null && <p>Estimated P&amp;L at bids {settlementResult(offset.pnl)}</p>}
      {offset.remaining > 0 && <p>No bid for the remaining {portfolioCount(offset.remaining)} contracts.</p>}
    </div>;
  }
  const loss = [exit.pnl, settlement?.expected, bet.unrealizedPnl].some(v => v != null && resultCents(v) < 0);
  const style = loss ? 'border-rose-400/35 bg-rose-400/5 text-rose-100' : 'border-zinc-700 bg-zinc-950/30 text-zinc-300';
  if (offset.type === 'blocked') {
    const reason = offset.reason === 'Trading closed' ? 'Closed · No sale or offset. Check settlement.'
      : offset.reason === 'No bids' ? 'No buyers · Neither route has liquidity.'
      : offset.reason === 'Check open order' ? 'Check open orders and remaining contracts first.'
      : offset.reason + ' · Wait for verified prices and position size.';
    return <p className={'mt-2 rounded-lg border px-2 py-1.5 text-xs ' + style}>
      <strong>Offset unavailable</strong> · {reason}
    </p>;
  }
  const { side, opposite, quantity, remaining, sellLimit, buyLimit, fee, proceeds, pnl, at } = offset;
  const count = portfolioCount(quantity);
  const partial = remaining > 0;
  return <div className={'mt-2 space-y-1 rounded-lg border text-xs leading-relaxed ' + (compact?'p-2 ':'p-3 ') + style}>
    <p className="font-semibold">{partial ? 'Partial offset' : 'Offset option'} · {count} contracts</p>
    <p>Sell {side} at <strong>{cents(sellLimit)} or higher</strong> or buy {opposite} at <strong>{cents(buyLimit)} or lower</strong>.</p>
    {partial && <p>{portfolioCount(remaining)} {side} would remain after a fill.</p>}
    <p className="text-zinc-300">Same contract only. Choose one route.</p>
    {!compact && <>
      <p>At the displayed bids, a sale would return {portfolioMoney(proceeds)} after an estimated {portfolioMoney(fee)} fee.
        {pnl !== null && <> Estimated sale P&amp;L <strong>{settlementResult(pnl)}</strong>.</>}</p>
      <p className="text-zinc-400">Checked {agoLabel(at,h.now)}. Select contracts as the unit. Check your remaining size and open orders.
        For a buy, verify Kalshi shows an offset on this exact outcome and review the actual fees.
        Fills can change. Offsetting reduces exposure and can lock in a loss.</p>
    </>}
  </div>;
}
