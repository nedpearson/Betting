import { subscription, encoded } from './_watch_device.ts';
export { subscription, validEndpoint } from './_watch_device.ts';
import { EXIT_QUOTE_TTL_MS, exitAlertQuote } from '../src/exitAlertQuote.ts';
import webPush from 'web-push';
import type { WatchSignal } from './_watch_calc.js';

type Keys = { publicKey: string; privateKey: string };
type Notice = WatchSignal & { id: number; kind: 'SELL' | 'TRIM' | 'EXIT' | 'FULL' };

export function createKeys(): Keys {
  return webPush.generateVAPIDKeys();
}

// The test contains no market data or user-supplied notification text.
export async function sendTestAlert(device: unknown, keys: Keys, nonce: string): Promise<boolean> {
  const sub = subscription(device);
  if (!sub || !encoded(keys?.publicKey,65) || !encoded(keys?.privateKey,32) ||
      typeof nonce !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(nonce)) return false;
  try {
    await webPush.sendNotification(sub, JSON.stringify({type:'my-bets-test', nonce, expires:Date.now()+30000}), {
      TTL:30, urgency:'high', timeout:4000,
      vapidDetails: { subject:'https://betting.bridgebox.ai', publicKey:keys.publicKey, privateKey:keys.privateKey },
    });
    return true;
  } catch { return false; }
}

export async function notify(event: Notice, devices: any[], keys: Keys,
  remove: (endpoint: string) => Promise<unknown>): Promise<void> {
  if (!Array.isArray(devices) || !encoded(keys?.publicKey, 65) || !encoded(keys?.privateKey, 32)) return;
  const { at, closes, id, ticker, side, kind } = event;
  const now = Date.now();
  const quote = exitAlertQuote(event,now);
  if (!quote || quote.kind !== kind) return;
  const {quantity,limit} = quote;
  const expires = Math.min(at + EXIT_QUOTE_TTL_MS, closes);
  const label = kind === 'SELL' ? 'HOLD → SELL' : kind === 'TRIM' ? 'Partial exit plan'
    : kind === 'FULL' ? 'Full exit available' : 'Partial exit available';
  const time = new Date(at).toLocaleTimeString('en-US',{timeZone:'America/Chicago',hour:'numeric',minute:'2-digit',second:'2-digit'});
  const price = Number((limit * 100).toFixed(2));
  const payload = JSON.stringify({
    id, ticker, expires, title: label + ' · ' + ticker,
    body: `At ${time} CT, bids covered ${quantity} ${side} contracts at ${price}¢ or higher. Minimum sell limit ${price}¢.`,
  });
  const seen = new Set<string>();
  await Promise.allSettled(devices.map(async raw => {
    const device = subscription(raw);
    if (!device || seen.has(device.endpoint)) return;
    seen.add(device.endpoint);
    const TTL = Math.floor((expires - Date.now()) / 1000);
    if (TTL < 1) return;
    try {
      await webPush.sendNotification(device, payload, {
        TTL, urgency: 'high', timeout: Math.min(TTL * 1000, 4000),
        vapidDetails: { subject: 'https://betting.bridgebox.ai', publicKey: keys.publicKey, privateKey: keys.privateKey },
      });
    } catch (error: any) {
      // One dead device must not prevent other browsers receiving the alert.
      if (error?.statusCode === 404 || error?.statusCode === 410) await remove(device.endpoint);
    }
  }));
}
