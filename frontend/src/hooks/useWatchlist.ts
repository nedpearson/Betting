import { useState, useEffect, useCallback } from 'react';
import { useAuth } from '../components/AuthGate';

const DEFAULT_WATCHLIST: string[] = [];

export function useWatchlist() {
  const { user } = useAuth();
  const storageKey = 'boi_user_watchlist:' + (user?.id || 'anonymous');
  const [watchlist, setWatchlist] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch {
      // fallback
    }
    return DEFAULT_WATCHLIST;
  });

  const saveWatchlist = useCallback((newList: string[]) => {
    setWatchlist(newList);
    try {
      localStorage.setItem(storageKey, JSON.stringify(newList));
    } catch (e) {
      console.warn('Failed to persist watchlist:', e);
    }
  }, [storageKey]);

  useEffect(() => {
    try {
      const stored = localStorage.getItem(storageKey);
      const next = stored ? JSON.parse(stored) : [];
      setWatchlist(Array.isArray(next) ? next.filter((v) => typeof v === 'string') : []);
    } catch { setWatchlist([]); }
  }, [storageKey]);

  const isWatchlisted = useCallback(
    (ticker: string) => {
      return watchlist.includes(ticker);
    },
    [watchlist]
  );

  const toggleWatchlist = useCallback(
    (ticker: string) => {
      if (watchlist.includes(ticker)) {
        saveWatchlist(watchlist.filter((t) => t !== ticker));
      } else {
        saveWatchlist([...watchlist, ticker]);
      }
    },
    [watchlist, saveWatchlist]
  );

  return {
    watchlist,
    isWatchlisted,
    toggleWatchlist,
  };
}
