import { useEffect, useRef, useState } from 'react';
import { REFRESH_MS } from '../weatherOddsStore';
import type { ExitBook, ReviewInput } from '../weatherExit';

// Fetch public depth independently from the forecast. Never send the side or
// quantity to the order book route. Clear failed books instead of reusing bids.
export function useExitBooks(tickers: string[]) {
  const key = JSON.stringify([...new Set(tickers)].sort());
  const [books, setBooks] = useState(new Map<string, ExitBook | null>());
  useEffect(() => {
    const tickers: string[] = JSON.parse(key);
    if (!tickers.length) return;
    let active: AbortController | null = null;
    const clear = () => { active?.abort(); active = null; setBooks(new Map()); };
    function refresh() {
      if (document.hidden || active) return;
      const run = active = new AbortController();
      const signal = AbortSignal.any([run.signal, AbortSignal.timeout(10000)]);
      const queue = [...tickers];
      async function worker() {
        while (queue.length && !signal.aborted) {
          const ticker = queue.shift()!;
          let value: ExitBook | null = null;
          try {
            const response = await fetch('/api/markets?' + new URLSearchParams({view:'weather_exit',ticker}),
              { cache:'no-store', signal });
            if (response.ok) value = await response.json();
          } catch { /* This market will be retried on the next poll. */ }
          if (!run.signal.aborted) setBooks(prev => new Map(prev).set(ticker, value));
        }
      }
      void Promise.all(Array.from({ length: Math.min(queue.length, 5) }, worker)).then(() => {
        if (active === run) active = null;
      });
    }
    function visible() { if (document.hidden) clear(); else refresh(); }
    setBooks(new Map());
    refresh();
    const timer = setInterval(refresh, REFRESH_MS);
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('boi:identity-changed', clear);
    return () => {
      active?.abort();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('boi:identity-changed', clear);
    };
  }, [key]);
  return books;
}

type Review = { action: 'HOLD' | 'SELL'; why: string; at: number };
const BATCH = 12, MAX_REQUESTS = 4, SCANS = 3;
const signature = (p: ReviewInput) => JSON.stringify([p.ticker, p.side, p.win, p.netBid]);

export function useExitReviews(inputs: ReviewInput[]) {
  const latest = useRef(inputs);
  latest.current = inputs;
  const [reviews, setReviews] = useState(new Map<string, Review>());
  const [notice, setNotice] = useState('');
  const [running, setRunning] = useState(false);
  const run = useRef<AbortController | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  function cancel() {
    if (timer.current) clearTimeout(timer.current);
    run.current?.abort();
    run.current = null;
  }
  function stop(message = 'Astra stopped.') {
    cancel();
    setRunning(false);
    setReviews(new Map());
    setNotice(message);
  }
  useEffect(() => {
    const reset = () => stop('');
    const hide = () => { if (document.hidden) reset(); };
    window.addEventListener('boi:identity-changed', reset);
    document.addEventListener('visibilitychange', hide);
    return () => {
      cancel();
      window.removeEventListener('boi:identity-changed', reset);
      document.removeEventListener('visibilitychange', hide);
    };
  }, []);

  async function scan(index: number) {
    if (document.hidden || (index === 1 && run.current)) return;
    const controller = run.current = new AbortController();
    const batch = latest.current.slice(0, BATCH * MAX_REQUESTS);
    if (!batch.length) return stop('Waiting for fresh comparisons. Start again when ready.');
    setRunning(true);
    setNotice('Astra reviewing · Scan ' + index + ' of ' + SCANS);
    const results = new Map<string, Review>();
    const at = Date.now();
    try {
      await Promise.all(Array.from({length:Math.ceil(batch.length / BATCH)}, async (_, i) => {
        const positions = batch.slice(i * BATCH, (i+1) * BATCH);
        const res = await fetch('/api/markets?view=exit_review', {
          method:'POST', headers:{'Content-Type':'application/json'}, cache:'no-store',
          signal:AbortSignal.any([controller.signal, AbortSignal.timeout(50000)]),
          body: JSON.stringify({ positions }),
        });
        const data = await res.json();
        if (!res.ok || !Array.isArray(data?.reviews) || data.reviews.length !== positions.length) throw Error();
        const seen = new Set<number>();
        for (const r of data.reviews) {
          const p = positions[r.index];
          if (!p || !Number.isInteger(r.index) || seen.has(r.index) || typeof r.why !== 'string' || !r.why.trim() ||
            r.action !== (p.netBid !== null && p.netBid > p.win ? 'SELL' : 'HOLD')) throw Error();
          seen.add(r.index);
          results.set(signature(p), { action:r.action, why:r.why, at });
        }
      }));
      if (controller.signal.aborted) return;
      setReviews(results);
      if (index < SCANS) {
        setNotice('Astra scan ' + index + ' of 3 complete · 90s between scans');
        timer.current = setTimeout(() => void scan(index + 1), 90000);
      } else {
        run.current = null;
        setRunning(false);
        setNotice('Astra completed 3 scans.');
      }
    } catch {
      if (!controller.signal.aborted) stop('Astra unavailable. Scans stopped. Live model comparisons continue.');
    }
  }
  function get(p: ReviewInput) {
    const item = reviews.get(signature(p));
    return item && Date.now() - item.at < 150000 ? item : null;
  }
  return { get, running, notice, start: () => void scan(1), stop: () => stop(),
    count: Math.min(inputs.length, BATCH * MAX_REQUESTS) };
}
