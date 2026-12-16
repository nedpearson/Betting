import { requireOwner } from './_auth.js';
import { tryProxyToBackend } from './_backend.js';

// Halt state must be durable and identical across serverless instances.
// - With the Python risk backend configured, the backend owns the halt state.
// - Without it, this deployment cannot place orders at all (see orders.ts), so
//   there is nothing to halt or resume. The only override is the env var
//   BOI_TRADING_HALTED=true, which every instance reads identically.
// Module-level memory is intentionally not used: it resets on cold start and
// differs between instances.

function envHalted(): boolean {
  return String(process.env.BOI_TRADING_HALTED || '').toLowerCase() === 'true';
}

// The backend's POST responses carry only `status`; derive the boolean so the UI
// never reads a confirmed halt as "not halted".
function normalizeBackend(data: any) {
  const halted = typeof data?.is_halted === 'boolean' ? data.is_halted : data?.status === 'HALTED';
  return { ...data, is_halted: halted, execution_available: true };
}

function standaloneStatus() {
  const halted = envHalted();
  return {
    status: halted ? 'HALTED' : 'EXECUTION_UNAVAILABLE',
    is_halted: halted,
    execution_available: false,
    reason: halted
      ? 'Halted by deployment setting BOI_TRADING_HALTED.'
      : 'No order service is connected. This app does not place orders; trades happen on Kalshi.',
    time: new Date().toISOString(),
  };
}

export default async function handler(req: any, res: any) {
  if (!await requireOwner(req, res)) return;
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');

  const isResume = req.method === 'DELETE' || req.query?.action === 'resume' || req.body?.action === 'resume';

  if (req.method === 'GET') {
    const proxied = await tryProxyToBackend('/api/kill_switch');
    if (proxied.proxied && proxied.data) return res.status(200).json(normalizeBackend(proxied.data));
    if (proxied.configured) {
      // Backend configured but unreachable: fail safe and report halted.
      return res.status(200).json({ status: 'HALTED', is_halted: true, execution_available: false,
        reason: 'Risk service unreachable; order execution is paused until it responds.', time: new Date().toISOString() });
    }
    return res.status(200).json(standaloneStatus());
  }

  if (req.method === 'POST' || req.method === 'DELETE') {
    // The backend requires the admin bearer token for halt/resume. Send it server-to-server
    // from BOI_ADMIN_TOKEN; it never reaches the browser.
    const adminToken = String(process.env.BOI_ADMIN_TOKEN || '').trim();
    const proxied = await tryProxyToBackend(isResume ? '/api/resume' : '/api/kill_switch', {
      method: 'POST',
      headers: adminToken ? { Authorization: `Bearer ${adminToken}` } : {},
    });
    if (proxied.proxied && proxied.data) return res.status(200).json(normalizeBackend(proxied.data));
    if (proxied.configured) {
      const why = proxied.status === 401 || proxied.status === 403 ? ' BOI_ADMIN_TOKEN is missing or does not match the risk service.'
        : proxied.status === 503 ? ' The risk service has no admin token configured.' : '';
      // Report the backend's real state rather than assuming the change failed one way or the other.
      const current = await tryProxyToBackend('/api/kill_switch');
      const halted = current.proxied && current.data ? Boolean(current.data.is_halted) : true;
      return res.status(502).json({ error: 'Risk service did not confirm the change.' + why, status: halted ? 'HALTED' : 'ACTIVE',
        is_halted: halted, execution_available: Boolean(current.proxied), time: new Date().toISOString() });
    }
    if (isResume && envHalted()) {
      return res.status(409).json({ error: 'Halt is set by the BOI_TRADING_HALTED deployment setting and cannot be cleared from the app.', ...standaloneStatus() });
    }
    return res.status(409).json({ error: 'No order service is connected, so there is nothing to halt or resume.', ...standaloneStatus() });
  }

  return res.status(405).json({ error: 'Method not allowed' });
}
