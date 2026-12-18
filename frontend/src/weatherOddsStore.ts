// Shared, live-refreshing cache of weather odds per Kalshi event. Every card for the
// same city/day shares one request; the server recomputes the model each time.
import { useEffect, useState } from 'react';
import type { Market } from './types';
import { screenWeather, weatherValue } from './pickQuality';
import { cityForTicker } from './weatherOdds';

type Entry = { data: any | null; error: string | null; at: number; listeners: Set<() => void>; timer: ReturnType<typeof setInterval> | null; inflight: boolean };
const entries = new Map<string, Entry>();
export const REFRESH_MS = 15000;
const STALE_MS = 3 * 60000;

export const eventOf = (ticker: string) => ticker.split('-').slice(0, 2).join('-');

async function load(event: string, e: Entry) {
  if (e.inflight) return;
  e.inflight = true;
  try {
    const r = await fetch('/api/markets?' + new URLSearchParams({ view: 'weather_odds', ticker: event }), { cache: 'no-store', signal: AbortSignal.timeout(14000) });
    const d = await r.json().catch(() => null);
    if (!r.ok || !d?.model || !Array.isArray(d.contracts) || d.contracts.some((c: any) => typeof c?.ticker !== 'string') || (d.event && d.event !== event)) throw Error(d?.error || 'Unavailable');
    e.data = d; e.error = null; e.at = Date.now();
  } catch (err: any) {
    e.error = err?.message || 'Unavailable';
    if (e.data && Date.now() - e.at > STALE_MS) e.data = null; // never show stale odds as live
  } finally {
    e.inflight = false;
    e.listeners.forEach(l => l());
  }
}

function subscribe(event: string, listener: () => void) {
  let e = entries.get(event);
  if (!e) { e = { data: null, error: null, at: 0, listeners: new Set(), timer: null, inflight: false }; entries.set(event, e); }
  const entry = e;
  entry.listeners.add(listener);
  if (!entry.timer) {
    if (!entry.data || Date.now() - entry.at > REFRESH_MS) void load(event, entry);
    entry.timer = setInterval(() => { if (document.visibilityState !== 'hidden') void load(event, entry); }, REFRESH_MS);
  }
  return () => {
    entry.listeners.delete(listener);
    if (!entry.listeners.size && entry.timer) { clearInterval(entry.timer); entry.timer = null; }
  };
}

// Coming back to a hidden tab: refresh every watched event right away instead of waiting for the timer.
if (typeof document !== 'undefined') {
  window.addEventListener('boi:identity-changed', () => {
    for (const entry of entries.values()) {
      if (entry.timer) clearInterval(entry.timer);
      entry.listeners.clear();
    }
    entries.clear();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') return;
    entries.forEach((e, ev) => { if (e.timer && Date.now() - e.at > REFRESH_MS) void load(ev, e); });
  });
}

function snapshot(ticker: string, market?: Market) {
  const e = entries.get(eventOf(ticker));
  // Never expose odds older than STALE_MS as live, whether polling is paused, pending or failing.
  const fresh = !!e?.data && Date.now() - e.at <= STALE_MS;
  const data = fresh ? screenWeather(e!.data, e!.error, market) : null;
  return { data, error: e?.error ?? null, at: fresh ? e!.at : 0, loading: !data && !e?.error };
}

/** Live odds for the event of `ticker` (null when not a supported weather market). */
export function useWeatherOdds(ticker: string, market?: Market) {
  const supported = !!cityForTicker(ticker);
  const event = eventOf(ticker);
  const [, force] = useState(0);
  useEffect(() => (supported ? subscribe(event, () => force(n => n + 1)) : undefined), [event, supported]);
  return supported ? snapshot(ticker, market) : null;
}

/** Subscribe to many markets at once; returns a lookup that re-renders on every update. */
export function useWeatherOddsMany(tickers: string[]) {
  const events = Array.from(new Set(tickers.filter(t => cityForTicker(t)).map(eventOf))).sort();
  const key = events.join(',');
  const [, force] = useState(0);
  useEffect(() => {
    const offs = events.map(ev => subscribe(ev, () => force(n => n + 1)));
    return () => offs.forEach(off => off());
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return (ticker: string, market?: Market) => (cityForTicker(ticker) ? snapshot(ticker, market) : null);
}

/**
 * The bracket the model rates most likely in an event. Highlighted when the model gives it 50%+
 * and the market isn't contradicting it, or when Kalshi's favourite is the same bracket (both agree).
 * A "conflict" only blocks it when the market rates the bracket lower than the model does.
 */
export function likelyWinner(contracts: any[]): string | null {
  let best: any = null, fav: any = null;
  for (const c of contracts ?? []) {
    if (typeof c.model_yes === 'number' && (!best || c.model_yes > best.model_yes)) best = c;
    if (typeof c.market_yes === 'number' && (!fav || c.market_yes > fav.market_yes)) fav = c;
  }
  if (!best || best.model_yes < 0.2) return null;
  if (fav && fav.ticker === best.ticker) return best.ticker;
  return best.model_yes >= 0.5 && !best.conflict ? best.ticker : null;
}

/** Live ranking score for a market: value picks first (by edge), then most-likely brackets, then the rest. */
export function liveRank(ticker: string, data: any): number {
  const row = data?.contracts?.find((c: any) => c.ticker === ticker);
  if (!row || row.holdReason || row.conflict) return 0;
  const value = weatherValue(row);
  if (value && value.net > 0) return 2 + value.net;
  return (likelyWinner(data.contracts) === ticker ? 1 : 0) + (row.model_yes ?? 0) * 0.01;
}

/** "12s ago" style label that the caller re-renders on a timer. */
export function agoLabel(at: number, now = Date.now()) {
  if (!at) return '';
  const s = Math.max(0, Math.round((now - at) / 1000));
  return s < 60 ? `${s}s ago` : `${Math.floor(s / 60)}m ${s % 60}s ago`;
}

/** Re-render every `ms` so "updated X ago" labels tick. */
export function useTick(ms = 5000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(t); }, [ms]);
  return now;
}
