import { provider } from './_access.js';
import { subscription, validEndpoint } from './_watch_device.js';

export async function storeWatch(op: string, args: Record<string, unknown> = {}) {
  const r = await provider('/rest/v1/rpc/boi_weather_exit', { p_gate: process.env.BOI_MEMBER_GATE, op, args });
  if (!r.ok || !r.data || typeof r.data !== 'object' || r.data.error) throw Error('Watch unavailable');
  return r.data;
}

// Only reached through ownerRoute, including the same-origin check for writes.
export async function watchOwner(req: any, res: any) {
  try {
    const op = req.query.watch;
    if (op === 'status' && req.method === 'GET') return res.status(200).json(await storeWatch(op));
    if (req.method !== 'POST') return res.status(405).json({ error: 'Unsupported method' });
    const endpoint = req.body?.endpoint;
    const args = op === 'subscribe' ? subscription(req.body?.subscription)
      : op === 'unsubscribe' && validEndpoint(endpoint) ? { endpoint } : null;
    if (!args) return res.status(400).json({ error: 'Invalid browser registration' });
    await storeWatch(op, args);
    return res.status(200).json({ ok: true });
  } catch {
    return res.status(503).json({ error: 'Exit monitoring unavailable' });
  }
}
