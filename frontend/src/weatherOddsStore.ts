// Shared, live-refreshing cache of weather odds per Kalshi event, so every market
// card for the same day/city makes one request a minute between them.
import { useEffect, useState } from 'react';
import { cityForTicker } from './weatherOdds';

type Entry = { data: any | null; error: string | null; at: number; listeners: Set<() => void>; timer: ReturnType<typeof setInterval> | null; inflight: boolean };
const entries = new Map<string, Entry>();
const REFRESH_MS = 60000;

export const eventOf = (ticker: string) => ticker.split('-').slice(0, 2).join('-');

async function load(event: string, e: Entry) {
  if (e.inflight) return;
  e.inflight = true;
  try {
    const r = await fetch('/api/markets?' + new URLSearchParams({ view: 'weather_odds', ticker: event }), { cache: 'no-store' });
    const d = await r.json().catch(() => null);
    if (!r.ok || !d?.model) throw Error(d?.error || 'Unavailable');
    e.data = d; e.error = null; e.at = Date.now();
  } catch (err: any) {
    e.error = err?.message || 'Unavailable';
    if (e.data && Date.now() - e.at > 3 * 60000) e.data = null; // never show stale odds as live
  } finally {
    e.inflight = false;
    e.listeners.forEach(l => l());
  }
}

/** Live odds for the event of `ticker` (null when not a supported weather market). */
export function useWeatherOdds(ticker: string) {
  const supported = !!cityForTicker(ticker);
  const event = eventOf(ticker);
  const [, force] = useState(0);
  useEffect(() => {
    if (!supported) return;
    let e = entries.get(event);
    if (!e) { e = { data: null, error: null, at: 0, listeners: new Set(), timer: null, inflight: false }; entries.set(event, e); }
    const entry = e, listener = () => force(n => n + 1);
    entry.listeners.add(listener);
    if (!entry.timer) { void load(event, entry); entry.timer = setInterval(() => void load(event, entry), REFRESH_MS); }
    return () => {
      entry.listeners.delete(listener);
      if (!entry.listeners.size && entry.timer) { clearInterval(entry.timer); entry.timer = null; }
    };
  }, [event, supported]);
  if (!supported) return null;
  const e = entries.get(event);
  return { data: e?.data ?? null, error: e?.error ?? null, loading: !e?.data && !e?.error };
}

/** The bracket the model rates most likely in an event, when it clears 50% and the market isn't contradicting it. */
export function likelyWinner(contracts: any[]): string | null {
  let best: any = null;
  for (const c of contracts ?? []) if (typeof c.model_yes === 'number' && (!best || c.model_yes > best.model_yes)) best = c;
  return best && best.model_yes >= 0.5 && !best.conflict ? best.ticker : null;
}
