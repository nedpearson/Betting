import { requireOwner } from './_auth.js';
import { tryProxyToBackend } from './_backend.js';
import { getKalshiCredentials, kalshiRequest } from './_kalshi.js';
import { mapPortfolio } from './_portfolio_mapping.js';

export default async function handler(req: any, res: any) {
  if (!await requireOwner(req, res)) return;
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
  res.setHeader('Surrogate-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');

  const backendRes = await tryProxyToBackend('/api/portfolio');
  if (backendRes.proxied && backendRes.data) {
    return res.status(200).json(backendRes.data);
  }

  const creds = getKalshiCredentials(req);
  if (!creds) return res.status(503).json({ status: 'unauthenticated', error: 'No Kalshi API key is configured for this deployment.' });

  const [balRes, posRes, ordersRes, fillsRes] = await Promise.all([
    kalshiRequest('GET', '/portfolio/balance', undefined, creds),
    kalshiRequest('GET', '/portfolio/positions?count_filter=position&limit=100', undefined, creds),
    kalshiRequest('GET', '/portfolio/orders?limit=25', undefined, creds),
    kalshiRequest('GET', '/portfolio/fills?limit=25', undefined, creds),
  ]);

  // Name each Kalshi lookup that failed (and its HTTP status) so the owner can see why cash is unavailable.
  const failed = ([['balance', balRes], ['positions', posRes], ['orders', ordersRes], ['fills', fillsRes]] as const)
    .filter(([, r]) => !r.ok).map(([name, r]) => ({
      lookup: name,
      http_status: typeof r.status === 'number' ? r.status : null,
      ...(r.error_code ? { error_code: r.error_code } : {}),
      ...(r.error_details ? { error_details: r.error_details } : {}),
    }));
  if (failed.length) {
    const authRejected = failed.some(f => f.http_status === 401 || f.http_status === 403);
    const rateLimited = failed.some(f => f.http_status === 429);
    const error = authRejected ? 'Kalshi rejected the saved API key. Check the key ID and private key in Vercel settings.'
      : rateLimited ? 'Kalshi is rate-limiting requests. Try again in a minute.'
      : 'Kalshi did not answer: ' + failed.map(f => f.lookup + (f.http_status ? ' (' + f.http_status + ')' : '')).join(', ') + '.';
    return res.status(503).json({ status: 'unavailable', error, failed });
  }
  const result = mapPortfolio(balRes.data || {}, posRes.data || {}, ordersRes.data || {}, fillsRes.data || {}, new Date().toISOString());
  if (!result) return res.status(503).json({ status: 'unavailable', error: 'Kalshi returned incomplete account data' });
  return res.status(200).json(result);
}
