import type { Market, Opportunity } from './types';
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

// Opens the exact event (the right city and date) on Kalshi with the exact bracket
// selected in Kalshi's trade panel. Kalshi's own site selects a bracket with the
// op_market_ticker query parameter; without it Kalshi selects some other bracket
// (often the last row), which looked like the wrong bet. Cards still say which row to tap.
export function kalshiSeriesUrl(ticker: string): string | null {
  if (!/^[A-Z0-9_]+-[A-Z0-9_.-]+$/.test(ticker)) return null;
  const parts = ticker.split('-');
  const event = parts.length >= 3 ? parts.slice(0, 2).join('-') : ticker;
  const base = `https://kalshi.com/markets/${parts[0].toLowerCase()}/${event.toLowerCase()}`;
  return parts.length >= 3 ? `${base}?op_market_ticker=${encodeURIComponent(ticker)}` : base;
}
export const kalshiEventUrl = kalshiSeriesUrl;

/** What to tap on Kalshi's event page so the right contract gets picked. */
export function kalshiTapHint(label: string | null | undefined, side?: 'YES' | 'NO' | null): string | null {
  const row = (label || '').trim();
  if (!row) return null;
  return side ? `On Kalshi, tap ${side === 'YES' ? 'Yes' : 'No'} on the “${row}” row` : `On Kalshi, find the “${row}” row`;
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
