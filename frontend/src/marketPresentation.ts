import type { Market, Opportunity } from './types';
import { quoteNumber } from './quoteMath';
import { isUncertifiedWeather } from './weatheredge';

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

// This destination opens a series, not a preselected contract or an order ticket.
export function kalshiSeriesUrl(ticker: string): string | null {
  const series = /^([A-Z0-9_]+)-[A-Z0-9_.-]+$/.exec(ticker)?.[1];
  return series ? `https://kalshi.com/markets/${series.toLowerCase()}` : null;
}

export function eligibleModelReview(market: Market, opportunity?: Opportunity): Opportunity | null {
  if (!opportunity || opportunity.ticker !== market.ticker || market.is_stale || marketStatus(market) !== 'Open'
      || !market.close_time || !Number.isFinite(Date.parse(market.close_time)) || Date.parse(market.close_time) <= Date.now()
      || isUncertifiedWeather(market) || isUncertifiedWeather(opportunity)
      || typeof opportunity.model !== 'string' || !opportunity.model.trim()
      || typeof opportunity.evidence_summary !== 'string' || !opportunity.evidence_summary.trim()
      || quoteNumber(opportunity.estimated_probability) === null || quoteNumber(opportunity.conservative_probability) === null
      || !['CANDIDATE', 'STRONG_CANDIDATE'].includes(opportunity.category)
      || !['BUY_YES', 'BUY_NO'].includes(opportunity.action)) return null;
  const ask = quoteNumber(opportunity.action === 'BUY_YES' ? market.yes_ask : market.no_ask);
  if (ask === null || ask <= 0 || ask >= 1) return null;
  return opportunity;
}
