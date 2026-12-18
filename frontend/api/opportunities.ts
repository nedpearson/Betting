import { ownerRoute } from './_access.js';
import { isUncertifiedWeather } from '../src/weatheredge.js';
import { tryProxyToBackend } from './_backend.js';
import { evaluateLiveMarkets } from './_eval.js';

async function handler(req: any, res: any) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
  res.setHeader('Surrogate-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');

  // 1. Try authoritative Python backend if connected and has active candidates
  const backendRes = await tryProxyToBackend('/api/opportunities');
  if (backendRes.proxied && backendRes.data && backendRes.data.count > 0) {
    const opportunities = Array.isArray(backendRes.data.opportunities) ? backendRes.data.opportunities.filter((item: unknown) => !isUncertifiedWeather(item)) : [];
    return res.status(200).json({ ...backendRes.data, count: opportunities.length, opportunities });
  }

  // 2. Authoritative live evaluation on Kalshi open order books
  const { opportunities, likelyWinners } = await evaluateLiveMarkets();

  return res.status(200).json({
    count: opportunities.length,
    opportunities, likelyWinners,
    checked_at: new Date().toISOString(),
  });
}

export default ownerRoute(handler);
