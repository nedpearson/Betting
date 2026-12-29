// Shared by the read-only owner watch. Only the exchange book sets the
// executable quantity and limit. Weather never supplies an exit price.
import type { Position } from '../src/types.js';
import { holdingDisplay, portfolioNumber } from '../src/components/portfolioDisplay.js';
import { heldSettlement } from '../src/holdingMath.js';
import { screenWeather } from '../src/pickQuality.js';
import { heldWeather, minuteHistoryCount } from '../src/weatherBoard.js';
import { weatherApproved } from '../src/weatherGuard.js';
import { cityForTicker, climateDay, localDay } from '../src/weatherOdds.js';
import { compareExit, priceExit, type ExitBook } from '../src/weatherExit.js';

export type WatchSignal = {
  ticker: string; side: 'YES' | 'NO'; contracts: number; action: 'HOLD' | 'SELL' | null;
  modelValidated: boolean;
  plan?: 'HOLD' | 'PARTIAL' | 'FULL';
  trim?: { quantity:number; limit:number; avg:number; exitFee:number };
  win: number | null; netBid: number | null; quantity: number; limit: number | null;
  avg: number | null; exitFee: number | null; proceeds: number | null;
  sell: number | null; hold: number | null; at: number; closes: number; reason: string; source: string | null;
};

function forecast(ticker: string, strike: string, raw: any, now: number) {
  // A bad or disputed forecast must never trigger a SELL. A genuine bid for
  // the watched contract can still be reported independently of the model.
  if (!raw?.model || !raw.city || typeof raw.event !== 'string' || !Array.isArray(raw.contracts) || raw.contracts.length !== 6 || raw.error ||
      raw.contracts.some((c: any) => typeof c?.ticker !== 'string')) return null;
  const row = raw.contracts.find((c: any) => c.ticker === ticker);
  const value = Number(strike.slice(1));
  const matches = strike[0] === 'B'
    ? row?.strike_type === 'between' && row.floor_strike === value - .5 && row.cap_strike === value + .5
    : (row?.strike_type === 'less' && row.cap_strike === value) ||
      (row?.strike_type === 'greater' && row.floor_strike === value);
  if (!matches) return null;
  const screened = screenWeather(raw, null, undefined, now);
  const estimate = heldWeather(ticker, screened, now);
  if (!estimate) return null;
  const source = estimate.source === 'Day-ahead' && minuteHistoryCount(screened) > 0
    ? 'MinuteTemp history' : estimate.source;
  return { ...estimate, source, modelValidated:weatherApproved(screened, now) };
}

export function calculateSignal(position: Position, verifiedAt: string, weather: any,
  book: ExitBook | undefined, now: number): WatchSignal | null {
  if (!book || !Number.isFinite(now) || typeof position?.ticker !== 'string' ||
      typeof position.side !== 'string' || !/^(yes|no)$/i.test(position.side)) return null;
  const { ticker } = position;
  const match = /^(KXHIGH[A-Z]+-\d{2}[A-Z]{3}\d{2})-(B-?\d{1,3}\.5|T-?\d{1,3})$/.exec(ticker);
  const city = cityForTicker(ticker);
  const day = city && climateDay(ticker, city);
  if (!city || !day || !match || localDay(city, day.start).event !== match[1]) return null;
  const closes = day.end - 60000;
  const bet = { ...holdingDisplay(position), verifiedAt };
  const { contracts } = bet;
  if (!contracts || !bet.side || bet.side.toLowerCase() !== position.side.toLowerCase() ||
      (position.max_payout != null && portfolioNumber(position.max_payout) !== contracts) ||
      (position.close_time != null && bet.closeTime?.getTime() !== closes) || closes <= now ||
      typeof book.fetched_at !== 'string' || typeof book.close_time !== 'string' ||
      ![book.fetched_at, book.close_time].every(t => /(Z|[+-]\d\d:\d\d)$/.test(t)) ||
      Date.parse(book.close_time) !== closes) return null;

  const full = priceExit(bet, book, now);
  if (full.at == null || full.at > now) return null;
  const side = bet.side === 'Yes' ? 'YES' : 'NO';
  const quantity = 'proceeds' in full ? contracts : full.available ?? 0;
  let limit: number | null = null, avg: number | null = null, exitFee: number | null = null, proceeds: number | null = null;
  if (quantity > 0) {
    // The original basis was verified above. For a shorter book, use only
    // gross proceeds and incremental fees of the fillable slice, never its P&L.
    const priced = 'proceeds' in full ? full : priceExit({
      ...bet, contracts: quantity, payout: quantity, cost: 0, realizedPnl: 0, fees: 0,
    }, book, now);
    if (!('proceeds' in priced)) return null;
    avg = priced.average;
    exitFee = priced.fee;
    proceeds = priced.proceeds;
    let remaining = Math.round(quantity * 100);
    for (const [bid, size] of side === 'YES' ? book.yes : book.no) {
      remaining -= Math.round(size * 100);
      if (remaining <= 0) { limit = bid; break; }
    }
    if (limit == null) return null;
  }

  const model = forecast(ticker, match[2], weather, now);
  const settlement = heldSettlement(bet, model?.yes ?? null, now);
  const comparison = compareExit(bet, full, settlement);
  const netBid = proceeds == null || quantity < contracts ? null :
    Math.round(proceeds * 10000) / Math.round(contracts * 10000);
  const action = comparison?.action ?? null;
  const reason = quantity === 0 ? 'No bids for ' + side + '.'
    : quantity < contracts ? 'Bids cover only part of the position.'
    : action === 'SELL' ? 'Net sale proceeds exceed the modeled settlement payout.'
    : action === 'HOLD' ? 'The modeled settlement payout meets or exceeds net sale proceeds.'
    : 'Forecast missing, stale or disputed. No decision.';
  // Keep model comparisons for the simulator. Only a separately validated
  // forecast may pass the publication boundary in changes().
  const modelValidated = model?.modelValidated === true;
  return { ticker, side, contracts, action, modelValidated, win: settlement?.chance ?? null, netBid,
    quantity, limit, avg, exitFee, proceeds, sell: full.pnl, hold: settlement?.expected ?? null,
    at: full.at, closes, reason, source: model?.source ?? null };
}
