import { ECDH } from 'node:crypto';
type Device = { endpoint: string; keys: { p256dh: string; auth: string } };

// Validate again at dispatch. A stored subscription must never turn the
// server into a client for arbitrary URLs. web-push does not follow redirects.
export function validEndpoint(endpoint: unknown): boolean {
  if (typeof endpoint !== 'string' || endpoint.length > 4096 ||
      !/^https:\/\/[a-z0-9.-]+\/[!-~]+$/.test(endpoint) || /[\\#]/.test(endpoint)) return false;
  try {
    const url = new URL(endpoint);
    if (url.href !== endpoint) return false;
    switch (url.hostname) {
      case 'fcm.googleapis.com':
        return /^\/(?:fcm\/send|wp)\/[\w.:-]+$/.test(url.pathname) && !url.search;
      case 'updates.push.services.mozilla.com':
        return /^\/wpush\/v[12]\/[\w=-]+$/.test(url.pathname) && !url.search;
      case 'web.push.apple.com':
        return /^\/[\w.=-]+$/.test(url.pathname) && !url.search;
      default:
        return /^[a-z0-9-]+\.notify\.windows\.com$/.test(url.hostname) &&
          /^\/w\/?$/.test(url.pathname) && /^\?token=[\w%+=/-]+$/.test(url.search);
    }
  } catch { return false; }
}

export function encoded(value: unknown, bytes: number): value is string {
  return typeof value === 'string' && value.length === Math.ceil(bytes * 4 / 3) &&
    Buffer.from(value, 'base64url').toString('base64url') === value;
}

export function subscription(raw: any): Device | null {
  if (!validEndpoint(raw?.endpoint)) return null;
  const { p256dh, auth } = raw.keys ?? {};
  if (!encoded(p256dh, 65) || !encoded(auth, 16)) return null;
  try {
    const point = Buffer.from(p256dh, 'base64url');
    if (point[0] !== 4) return null;
    ECDH.convertKey(point, 'prime256v1');
    return { endpoint: raw.endpoint, keys: { p256dh, auth } };
  } catch { return null; }
}
