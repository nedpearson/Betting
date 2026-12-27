import type { Market, Opportunity } from './types';
import { isQuarterMarket } from './pickPriority.ts';
import { modelValue } from './pickQuality';
import { quoteNumber } from './quoteMath';
import { isUncertifiedWeather } from './weatheredge';
import { cityForTicker } from './weatherOdds';

export function quoteCents(value: unknown): string {
  const price = quoteNumber(value);
  return price === null ? 'No quote' : `${Number((price * 100).toFixed(2))}¢`;
}

export function closeLabel(value: unknown): string {
  if (typeof value !== 'string' || !/(Z|[+-]\d\d:\d\d)$/.test(value) || !Number.isFinite(Date.parse(value))) return 'Time unavailable';
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(new Date(value));
}

export function marketStatus(market: Market): string {
  if (['settled', 'finalized'].includes(market.status)) return 'Settled';
  if (market.status === 'closed' || (market.close_time && Number.isFinite(Date.parse(market.close_time)) && Date.parse(market.close_time) <= Date.now())) return 'Closed';
  if (['inactive', 'paused'].includes(market.status)) return 'Paused';
  return ['active', 'open'].includes(market.status) ? 'Open' : 'Status unavailable';
}

export function marketCategory(market: Market): string {
  if (/weather|climate/i.test(market.category || '') || isUncertifiedWeather(market)) return 'Weather';
  return market.category || 'Other';
}

export function weatherCityLabel(ticker: string): string | null {
  const prefix = ticker.split('-')[0];
  const cities: Record<string, string> = { KXHIGHDEN: 'Denver', KXHIGHNY: 'New York', KXHIGHCHI: 'Chicago', KXHIGHMIA: 'Miami', KXHIGHLAX: 'Los Angeles', KXHIGHAUS: 'Austin' };
  return cities[prefix] || null;
}

/** Where a weather bet is measured, e.g. "New York (Central Park) · KNYC station". */
export function weatherLocationLabel(ticker: string): string | null {
  const c = cityForTicker(ticker);
  return c ? `${c.name} · ${c.station} station` : null;
}

export type KalshiLinkOptions = {
  eventTicker?: string | null;
  side?: 'YES' | 'NO' | 'yes' | 'no' | null;
};

// Keep the complete contract and selected side through Kalshi's event redirect.
// Supplied exchange event metadata must agree; never substitute a broader event
// or series when a contract's destination cannot be determined.
export function kalshiSeriesUrl(ticker: string, options: KalshiLinkOptions = {}): string | null {
  const validTicker = (value: unknown): value is string => typeof value === 'string' && value.length <= 128
    && /^[A-Z0-9_]+(?:-[A-Z0-9_]+(?:\.[A-Z0-9_]+)*)+$/.test(value);
  if (!validTicker(ticker)) return null;
  const parts = ticker.split('-');
  const suppliedEvent = options.eventTicker;
  // A three-segment contract has the standard SERIES-EVENT-OUTCOME layout.
  // More segments are ambiguous without the exchange's event_ticker field.
  const event = suppliedEvent == null ? (parts.length === 3 ? parts.slice(0, 2).join('-') : null) : suppliedEvent;
  if (!validTicker(event) || !ticker.startsWith(event + '-')) return null;
  const side = options.side;
  if (side != null && !['YES', 'NO', 'yes', 'no'].includes(side)) return null;
  const query = new URLSearchParams({ op_market_ticker: ticker });
  if (side) query.set('op_order_side', side.toLowerCase());
  // Match the canonical paths linked from Kalshi's 15-minute crypto catalog.
  const asset = /^KX(BTC|ETH|SOL|XRP)15M$/.exec(parts[0])?.[1];
  const slug = asset ? `${asset.toLowerCase()}-15-min/` : '';
  const base = `https://kalshi.com/markets/${parts[0].toLowerCase()}/${slug}${event.toLowerCase()}`;
  return `${base}?${query}`;
}
export const kalshiEventUrl = kalshiSeriesUrl;

/** A short identity check for the contract and side carried to Kalshi. */
export function kalshiTapHint(label: string | null | undefined, side?: 'YES' | 'NO' | null): string | null {
  const row = (label || '').trim();
  if (!row) return null;
  return side ? `On Kalshi, confirm ${side} · “${row}”` : `On Kalshi, confirm “${row}”`;
}

export function eligibleModelReview(market: Market, opportunity?: Opportunity): Opportunity | null {
  if (!opportunity || isQuarterMarket(market) || opportunity.ticker !== market.ticker || market.is_stale || marketStatus(market) !== 'Open'
      || !market.close_time || !Number.isFinite(Date.parse(market.close_time)) || Date.parse(market.close_time) <= Date.now()
      || isUncertifiedWeather(market) || isUncertifiedWeather(opportunity)
      || typeof opportunity.model !== 'string' || !opportunity.model.trim()
      || typeof opportunity.evidence_summary !== 'string' || !opportunity.evidence_summary.trim()
      || quoteNumber(opportunity.estimated_probability) === null || quoteNumber(opportunity.conservative_probability) === null
      || !['CANDIDATE', 'STRONG_CANDIDATE'].includes(opportunity.category)
      || !['BUY_YES', 'BUY_NO'].includes(opportunity.action)) return null;
  return modelValue(market, opportunity) ? opportunity : null;
}
