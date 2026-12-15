import { requireAuth } from './_auth.js';

const TICKER_RE = /^[A-Z0-9._:-]{1,128}$/;

function watchlistConfig() {
  const url = process.env.BOI_AUTH_URL?.replace(/\/$/, '');
  const key = process.env.BOI_AUTH_PUBLISHABLE_KEY;
  if (!url || !key) return null;
  return { url, key };
}

function parseTicker(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const ticker = value.trim().toUpperCase();
  return TICKER_RE.test(ticker) ? ticker : null;
}

export async function handleWatchlist(req: any, res: any) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!['GET', 'POST', 'DELETE'].includes(req.method)) {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  const user = await requireAuth(req, res);
  if (!user) return;

  const config = watchlistConfig();
  const token = req.boiVerifiedAccessToken;
  if (!config || !token) {
    return res.status(503).json({ error: 'Authenticated watchlist storage is unavailable' });
  }

  let ticker: string | null = null;
  if (req.method !== 'GET') {
    let parsed: any;
    try { parsed = typeof req.body === 'string' ? JSON.parse(req.body) : (req.body || {}); }
    catch { return res.status(400).json({ error: 'Invalid JSON request' }); }
    ticker = parseTicker(parsed.ticker);
    if (!ticker) return res.status(400).json({ error: 'Invalid Kalshi market ticker' });
  }

  const api = config.url + '/rest/v1/user_watchlists';
  let path = api;
  const headers: Record<string, string> = {
    apikey: config.key,
    Authorization: 'Bearer ' + token,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  let body: string | undefined;

  if (req.method === 'GET') {
    path += '?select=ticker,created_at&user_id=eq.' + encodeURIComponent(user.id) + '&order=created_at.asc&limit=200';
  } else if (req.method === 'POST') {
    path += '?on_conflict=user_id,ticker';
    headers.Prefer = 'resolution=ignore-duplicates,return=minimal';
    body = JSON.stringify({ user_id: user.id, ticker });
  } else {
    path += '?user_id=eq.' + encodeURIComponent(user.id) + '&ticker=eq.' + encodeURIComponent(ticker!);
    headers.Prefer = 'return=minimal';
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 7000);
    let result: Response;
    try {
      result = await fetch(path, {
        method: req.method,
        headers,
        body,
        signal: controller.signal,
        cache: 'no-store',
      });
    } finally {
      clearTimeout(timeout);
    }
    if (!result.ok) {
      console.error('Watchlist storage request rejected:', result.status);
      return res.status(502).json({ error: 'Unable to sync watchlist with secure storage' });
    }

    if (req.method === 'GET') {
      const rows = await result.json();
      if (!Array.isArray(rows)) return res.status(502).json({ error: 'Invalid watchlist response' });
      return res.status(200).json({ tickers: rows.map((row: any) => row.ticker).filter((t: any) => typeof t === 'string') });
    }
    return res.status(200).json({ success: true, ticker });
  } catch {
    return res.status(503).json({ error: 'Watchlist service is temporarily unavailable' });
  }
}
