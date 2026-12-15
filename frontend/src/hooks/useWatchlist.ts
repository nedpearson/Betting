import { useState, useEffect, useCallback, useRef } from 'react';
import { useAuth } from '../components/AuthGate';

export function useWatchlist() {
  const { user } = useAuth();
  const [watchlist, setWatchlist] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(new Set<string>());

  useEffect(() => {
    let active = true;
    setWatchlist([]);
    setError(null);
    setLoading(true);
    if (!user?.id) {
      setLoading(false);
      return () => { active = false; };
    }

    fetch('/api/auth?resource=watchlist', { credentials: 'same-origin', cache: 'no-store' })
      .then(async (response) => {
        if (response.status === 401) window.dispatchEvent(new Event('boi:session-expired'));
        if (!response.ok) throw new Error('Unable to retrieve your saved watchlist');
        const payload = await response.json();
        if (!Array.isArray(payload.tickers)) throw new Error('Invalid watchlist response');
        if (active) setWatchlist(payload.tickers.filter((s: unknown): s is string => typeof s === 'string'));
      })
      .catch((err) => {
        if (active) setError(err.message || 'Watchlist synchronization failed');
      })
      .finally(() => { if (active) setLoading(false); });

    return () => { active = false; };
  }, [user?.id]);

  const isWatchlisted = useCallback(
    (ticker: string) => watchlist.includes(ticker),
    [watchlist],
  );

  const toggleWatchlist = useCallback(async (ticker: string) => {
    const normalized = ticker.toUpperCase().trim();
    if (!user?.id || loading || pending.current.has(normalized)) return;
    if (!/^[A-Z0-9._:-]{1,128}$/.test(normalized)) {
      setError('Invalid market ticker');
      return;
    }
    pending.current.add(normalized);
    const wasSaved = watchlist.includes(normalized);
    setError(null);

    setWatchlist((current) =>
      wasSaved ? current.filter((t) => t !== normalized) :
        current.includes(normalized) ? current : [...current, normalized],
    );

    try {
      const response = await fetch('/api/auth?resource=watchlist', {
        method: wasSaved ? 'DELETE' : 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticker: normalized }),
      });
      if (response.status === 401) window.dispatchEvent(new Event('boi:session-expired'));
      if (!response.ok) throw new Error('Could not save watchlist change');
    } catch (err: any) {
      setWatchlist((current) =>
        wasSaved ? (current.includes(normalized) ? current : [...current, normalized]) :
          current.filter((t) => t !== normalized),
      );
      setError(err.message || 'Watchlist synchronization failed');
    } finally {
      pending.current.delete(normalized);
    }
  }, [loading, user?.id, watchlist]);

  return { watchlist, loading, error, isWatchlisted, toggleWatchlist };
}
