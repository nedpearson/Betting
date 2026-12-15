import { requireOwner } from './_auth.js';
import { tryProxyToBackend } from './_backend.js';
import { isUncertifiedWeather } from '../src/weatheredge.js';

export default async function handler(req: any, res: any) {
  if (!await requireOwner(req, res)) return;
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  if (process.env.BOI_MODE !== 'live' ||
      process.env.BOI_LIVE_EXECUTION_CONFIRMED !== 'I_UNDERSTAND_REAL_MONEY_IS_AT_RISK') {
    return res.status(403).json({success:false,status:'REJECTED',reason:'Real-money order entry requires explicit owner-only server configuration.'});
  }

  if (isUncertifiedWeather(req.body)) {
    return res.status(403).json({ success: false, status: 'REJECTED', reason: 'Weather model is research-only; independent certification required.' });
  }

  // 1. If authoritative Python backend is configured, route strictly through it
  const backendRes = await tryProxyToBackend('/api/orders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req.body),
  });

  if (backendRes.configured) {
    if (backendRes.proxied && backendRes.data) {
      return res.status(backendRes.status || 200).json(backendRes.data);
    }
    // Prevent silent fallback on critical mutating operations when authoritative backend is configured
    return res.status(backendRes.status || 502).json({
      success: false,
      status: 'BACKEND_ERROR',
      reason: backendRes.error || 'Authoritative backend execution failed or timed out',
    });
  }

  // Never bypass the central risk and authorization service.
  return res.status(503).json({ success: false, status: 'BACKEND_REQUIRED',
    reason: 'Central risk service is unavailable. Direct exchange order submission is disabled.' });
}
