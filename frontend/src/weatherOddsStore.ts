// Shared, live-refreshing cache of weather odds per Kalshi event. Every card for the
// same city/day shares one request; the server recomputes the model each time.
import { useEffect, useState } from 'react';
import type { Market } from './types';
import { guardWeatherSnapshot } from './weatherGuard';
import { screenWeather } from './pickQuality';
import { cityForTicker, localDay, minuteCities } from './weatherOdds';

export type MinuteStation = { day: string; time: string; temperature_f: number; high_f: number | null };
type Entry = { station?: MinuteStation; data: any | null; error: string | null; at: number; listeners: Set<() => void>; timer: ReturnType<typeof setInterval> | null; inflight: boolean };
const entries = new Map<string, Entry>();
export const REFRESH_MS = 15000;
const STALE_MS = 3 * 60000;

export const eventOf = (ticker: string) => ticker.split('-').slice(0, 2).join('-');

async function load(event: string, e: Entry) {
  if (e.inflight) return;
  e.inflight = true;
  let station: MinuteStation | undefined;
  try {
    const r = await fetch('/api/markets?' + new URLSearchParams({ view: 'weather_odds', ticker: event }), { cache: 'no-store', signal: AbortSignal.timeout(14000) });
    const d = await r.json().catch(() => null);
    // A quote or forecast failure can still carry a verified private observation.
    // Keep it independent of the last successful odds and clear it on any outage.
    const city = cityForTicker(event);
    if ((r.ok || r.status === 502) && city && d?.event === event && d.city?.key === city.key &&
        d.city.station === city.station && minuteCities.some(key => key === city.key)) {
      station = d.minute_station;
    }
    if (!r.ok || !d?.model || !Array.isArray(d.contracts) || d.contracts.some((c: any) => typeof c?.ticker !== 'string') || (d.event && d.event !== event)) throw Error(d?.error || 'Unavailable');
    const { minute_station, ...odds } = d;
    e.data = odds; e.error = null; e.at = Date.now();
  } catch (err: any) {
    e.error = err?.message || 'Unavailable';
    if (e.data && Date.now() - e.at > STALE_MS) e.data = null; // never show stale odds as live
  } finally {
    e.station = station;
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

function currentStation(ticker: string, reading?: MinuteStation) {
  if (!reading || !Number.isFinite(reading.temperature_f) ||
      (reading.high_f !== null && (!Number.isFinite(reading.high_f) || reading.high_f < reading.temperature_f)) ||
      typeof reading.time !== 'string' || !/(Z|[+-]\d\d:\d\d)$/.test(reading.time)) return null;
  const city = cityForTicker(ticker);
  if (!city) return null;
  const now = Date.now(), time = Date.parse(reading.time), { day } = localDay(city, now);
  return reading.day === day.date && time >= day.start && time <= now && now-time < (city.key === 'nyc' ? 90 : 20)*60000
    ? reading : null;
}

function snapshot(ticker: string, market?: Market) {
  const e = entries.get(eventOf(ticker));
  // Never expose odds older than STALE_MS as live, whether polling is paused, pending or failing.
  const fresh = !!e?.data && Date.now() - e.at <= STALE_MS;
  const data = fresh ? guardWeatherSnapshot(screenWeather(e!.data, e!.error, market)) : null;
  return { data, station: currentStation(ticker, e?.station), error: e?.error ?? null, at: fresh ? e!.at : 0, loading: !data && !e?.error };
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
