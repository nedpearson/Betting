import { cityForTicker } from '../weatherOdds';
import { useEffect, useRef, useState } from 'react';
import { REFRESH_MS } from '../weatherOddsStore';
import type { ExitBook, ReviewInput } from '../weatherExit';

// Fetch public depth independently from the forecast. Never send the side or
// quantity to the order book route. Clear failed books instead of reusing bids.
export function useExitBooks(tickers: string[]) {
  const key = JSON.stringify([...new Set(tickers)].sort());
  const [books, setBooks] = useState(new Map<string, ExitBook | null | 'closed'>());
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
          let value: ExitBook | null | 'closed' = null;
          try {
            const response = await fetch('/api/markets?' + new URLSearchParams({view:cityForTicker(ticker) ? 'weather_exit' : 'position_exit',ticker}),
              { cache:'no-store', signal });
            if (response.status === 409) value = 'closed';
            else if (response.ok) value = await response.json();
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

type Candidate = { input: ReviewInput; conditional: boolean; label: string };
type Scan = { number: number; at: number; rows: (Candidate & Review)[] };

export function useExitReviews(inputs: Candidate[]) {
  const [history, setHistory] = useState<Scan[]>([]);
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
    const reset = () => { setHistory([]); stop(''); };
    const hide = () => { if (document.hidden) stop(''); };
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
    if (index === 1) { setHistory([]); setReviews(new Map()); }
    setRunning(true);
    setNotice('Astra reviewing · Scan ' + index + ' of ' + SCANS);
    const results = new Map<string, Review>();
    const at = Date.now();
    let failure = 'Astra unavailable.';
    try {
      await Promise.all(Array.from({length:Math.ceil(batch.length / BATCH)}, async (_, i) => {
        const positions = batch.slice(i * BATCH, (i+1) * BATCH).map(({input}) => input);
        const res = await fetch('/api/markets?view=exit_review', {
          method:'POST', headers:{'Content-Type':'application/json'}, cache:'no-store',
          signal:AbortSignal.any([controller.signal, AbortSignal.timeout(50000)]),
          body: JSON.stringify({ positions }),
        });
        const data = await res.json();
        if (!res.ok) {
          const messages = new Map([
            ['model_not_found','This project cannot access Astra.'], ['insufficient_quota','Astra API quota unavailable.'],
            ['rate_limited','Astra rate limit reached.'], ['unconfigured','Astra is not configured.'],
            ['invalid_output','Astra’s answer did not pass the comparison check.'],
            ['credential_rejected','Astra credentials rejected.'], ['permission_denied','Astra access denied.'],
            ['request_rejected','Astra rejected this request.'], ['incomplete','Astra returned an incomplete review.'],
          ]);
          failure = messages.get(data?.code) ?? failure;
          throw Error();
        }
        if (!Array.isArray(data?.reviews) || data.reviews.length !== positions.length) throw Error();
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
      // Keep an explicitly dated record of every completed review. Hide
      // historical and disputed decisions from the live comparison.
      const rows = batch.map(c => ({...c, ...results.get(signature(c.input))!}));
      setHistory(old => [...old, { number:index, at, rows }].slice(-SCANS));
      for (const c of batch) if (c.conditional) results.delete(signature(c.input));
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
      if (!controller.signal.aborted) stop(failure + ' Scans stopped. Live model comparisons continue.');
    }
  }
  function get(p: ReviewInput) {
    const item = reviews.get(signature(p));
    return item && Date.now() - item.at < 150000 ? item : null;
  }
  return { get, running, notice, history, start: () => void scan(1), stop: () => stop(),
    count: Math.min(inputs.length, BATCH * MAX_REQUESTS) };
}
