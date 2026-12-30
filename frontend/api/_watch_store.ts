import { provider } from './_access.js';
import { paperStore } from './_paper_watch.js';
import { minuteStore } from './_minute_store.js';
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
    if (op === 'minute-paper' && req.method === 'GET') return res.status(200).json(await minuteStore('status'));
    if (op === 'status' && req.method === 'GET') return res.status(200).json(await storeWatch(op));
    if (op === 'paper' && req.method === 'GET') return res.status(200).json(await paperStore('paper'));
    if (req.method !== 'POST') return res.status(405).json({ error: 'Unsupported method' });
    const endpoint = req.body?.endpoint;
    if (op === 'paper-state' && typeof req.body?.enabled === 'boolean') {
      return res.status(200).json(await paperStore('paper-state',{enabled:req.body.enabled}));
    }
    if (op === 'test-alert') {
      const nonce = req.body?.nonce;
      if (!validEndpoint(endpoint) || typeof nonce !== 'string' ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(nonce)) {
        return res.status(400).json({ok:false});
      }
      // The browser can identify only its existing registered subscription.
      const {device,keys} = await paperStore('test',{endpoint});
      const {sendTestAlert} = await import('./_watch_push.js');
      if (device?.endpoint !== endpoint || !await sendTestAlert(device,keys,nonce)) {
        return res.status(503).json({ok:false});
      }
      return res.status(200).json({ok:true});
    }
    const args = op === 'subscribe' ? subscription(req.body?.subscription)
      : op === 'unsubscribe' && validEndpoint(endpoint) ? { endpoint } : null;
    if (!args) return res.status(400).json({ error: 'Invalid browser registration' });
    await storeWatch(op, args);
    return res.status(200).json({ ok: true });
  } catch {
    return res.status(503).json({ error: 'Exit monitoring unavailable' });
  }
}
