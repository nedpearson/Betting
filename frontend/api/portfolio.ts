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
  if (!creds) return res.status(503).json({ status: 'unauthenticated', error: 'Account credentials unavailable' });

  const [balRes, posRes, ordersRes, fillsRes] = await Promise.all([
    kalshiRequest('GET', '/portfolio/balance', undefined, creds),
    kalshiRequest('GET', '/portfolio/positions?count_filter=position&limit=100', undefined, creds),
    kalshiRequest('GET', '/portfolio/orders?limit=25', undefined, creds),
    kalshiRequest('GET', '/portfolio/fills?limit=25', undefined, creds),
  ]);

  if (!balRes.ok || !posRes.ok || !ordersRes.ok || !fillsRes.ok) {
    return res.status(503).json({ status: 'unavailable', error: 'Account data could not be verified' });
  }
  const result = mapPortfolio(balRes.data || {}, posRes.data || {}, ordersRes.data || {}, fillsRes.data || {}, new Date().toISOString());
  if (!result) return res.status(503).json({ status: 'unavailable', error: 'Kalshi returned incomplete account data' });
  return res.status(200).json(result);
}
