import { subscription, encoded } from './_watch_device.ts';
export { subscription, validEndpoint } from './_watch_device.ts';
import webPush from 'web-push';
import type { WatchSignal } from './_watch_calc.js';

type Keys = { publicKey: string; privateKey: string };
type Notice = WatchSignal & { id: number; kind: 'SELL' | 'EXIT' | 'FULL' };

export function createKeys(): Keys {
  return webPush.generateVAPIDKeys();
}

export async function notify(event: Notice, devices: any[], keys: Keys,
  remove: (endpoint: string) => Promise<unknown>): Promise<void> {
  if (!Array.isArray(devices) || !encoded(keys?.publicKey, 65) || !encoded(keys?.privateKey, 32)) return;
  const { at, closes, id, ticker, quantity, contracts, limit, avg, side, kind } = event;
  const now = Date.now();
  const expires = Math.min(at + 34000, closes);
  if (![at, closes, quantity, contracts, avg, limit].every(Number.isFinite) ||
      at > now || expires - now < 1000 || !['YES','NO'].includes(side) ||
      !/^KXHIGH[A-Z]+-\d{2}[A-Z]{3}\d{2}-(B-?\d{1,3}\.5|T-?\d{1,3})$/.test(ticker) ||
      quantity <= 0 || quantity > contracts || Math.abs(quantity * 100 - Math.round(quantity * 100)) > 1e-6 ||
      limit == null || avg == null || limit <= 0 || limit > avg + 1e-9 || avg >= 1 ||
      Math.abs(limit * 10000 - Math.round(limit * 10000)) > 1e-6) return;
  const full = quantity === contracts;
  if (kind === 'SELL') {
    if (!full || event.action !== 'SELL') return;
  } else if (ticker !== 'KXHIGHNY-26DEC26-B46.5' || side !== 'NO' ||
             !(kind === 'EXIT' || (kind === 'FULL' && full))) return;

  const label = kind === 'SELL' ? 'HOLD → SELL' : full ? 'Full exit available' : 'Partial exit available';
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
