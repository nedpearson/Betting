/**
 * Kalshi signed API client.
 *
 * Authenticated responses are never shared or cached between visitors.
 * Unauthenticated public GETs retain their short cache; credential checks reach the exchange.
 * Supports Ed25519 and RSA-PSS keys.
 */
import crypto from 'node:crypto';

export interface KalshiCredentials {
  keyId: string;
  privateKeyPem: string;
}

export function getKalshiCredentials(req?: any): KalshiCredentials | null {
  const envKeyId = process.env.KALSHI_KEY_ID || process.env.BOI_KALSHI_KEY_ID;
  const envPrivKey = process.env.KALSHI_PRIVATE_KEY || process.env.BOI_KALSHI_PRIVATE_KEY;

  // Legacy owner endpoint compatibility. This must never be called from a shared
  // member API. The member API retrieves only its session-scoped encrypted key.
  const headerKeyId = req?.headers?.['x-kalshi-key-id'];
  const headerPrivKey = req?.headers?.['x-kalshi-private-key'];
  const bodyKeyId = req?.body?.key_id;
  const bodyPrivKey = req?.body?.private_key;

  const keyId = String(headerKeyId || bodyKeyId || envKeyId || '').trim();
  const privKey = String(headerPrivKey || bodyPrivKey || envPrivKey || '').trim();
  if (!keyId || !privKey) return null;
  return { keyId, privateKeyPem: normalizePrivateKeyPem(privKey) };
}

/** Normalize pasted literal newline escapes and bare base64 without changing PEM key type. */
export function normalizePrivateKeyPem(raw: string): string {
  const pem = raw.trim().replace(/\\n/g, '\n');
  return pem.includes('-----BEGIN ') ? pem : `-----BEGIN PRIVATE KEY-----\n${pem}\n-----END PRIVATE KEY-----`;
}

/** Kalshi RSA signatures require PSS with SHA-256 and a digest-length salt. */
export function kalshiSignature(message: Buffer, key: crypto.KeyObject): Buffer {
  if (key.asymmetricKeyType === 'ed25519') return crypto.sign(null, message, key);
  if (key.asymmetricKeyType === 'rsa' || key.asymmetricKeyType === 'rsa-pss') {
    return crypto.sign('sha256', message, {
      key,
      padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
      saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST,
    });
  }
  throw new Error('Unsupported Kalshi signing key type');
}

export function signKalshiHeaders(
  method: string, path: string, keyId: string, privateKeyPem: string
): Record<string, string> {
  const timestamp = Date.now().toString();
  const cleanPath = (path.startsWith('/trade-api/v2') ? path : '/trade-api/v2' + path).split('?')[0];
  const message = Buffer.from(timestamp + method.toUpperCase() + cleanPath);
  const key = crypto.createPrivateKey(privateKeyPem);
  return {
    'Content-Type': 'application/json',
    'KALSHI-ACCESS-KEY': keyId,
    'KALSHI-ACCESS-SIGNATURE': kalshiSignature(message, key).toString('base64'),
    'KALSHI-ACCESS-TIMESTAMP': timestamp,
  };
}

// Public responses only. Account data and credential verification never enter this cache.
interface CacheEntry { ts: number; data: any }
const apiCache: Record<string, CacheEntry> = {};

function safeUpstreamError(data: any): { error_code?: string; error_details?: string } {
  const error = data?.error && typeof data.error === 'object' ? data.error : data;
  // Keep bounded protocol identifiers, never arbitrary text, headers, PEMs, UUIDs, or signatures.
  const code = typeof error?.code === 'string' && /^[a-z][a-z_]{0,63}$/.test(error.code) ? error.code : undefined;
  const details = typeof error?.details === 'string' && /^[A-Z][A-Z_]{0,63}$/.test(error.details) ? error.details : undefined;
  return { ...(code ? { error_code: code } : {}), ...(details ? { error_details: details } : {}) };
}

export async function kalshiRequest(
  method: string, endpoint: string, body?: any, creds?: KalshiCredentials | null
): Promise<{ ok: boolean; status: number; data?: any; error?: string; error_code?: string; error_details?: string }> {
  const cleanEndpoint = endpoint.startsWith('/') ? endpoint : '/' + endpoint;
  const host = 'https://external-api.kalshi.com';
  const canCache = method.toUpperCase() === 'GET' && !creds &&
    !/^\/portfolio(?:\/|$)/.test(cleanEndpoint.split('?')[0]);
  const now = Date.now();
  if (canCache && apiCache[cleanEndpoint] && now - apiCache[cleanEndpoint].ts < 10000) {
    return { ok: true, status: 200, data: apiCache[cleanEndpoint].data };
  }

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (creds) {
    try {
      Object.assign(headers, signKalshiHeaders(method, '/trade-api/v2' + cleanEndpoint, creds.keyId, creds.privateKeyPem));
    } catch {
      return { ok: false, status: 400, error: 'Invalid signing key' };
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(host + '/trade-api/v2' + cleanEndpoint, {
      method: method.toUpperCase(),
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
      cache: 'no-store',
      redirect: 'error',
    });
    const data = await response.json().catch(() => ({}));
    if (response.status === 429) {
      return { ok: false, status: 429, error: 'Exchange rate limit: try again shortly', ...safeUpstreamError(data) };
    }
    if (!response.ok) {
      const error = typeof data?.error?.message === 'string' ? data.error.message :
        typeof data?.error === 'string' ? data.error :
        typeof data?.message === 'string' ? data.message : `Kalshi HTTP ${response.status}`;
      return { ok: false, status: response.status, error, ...safeUpstreamError(data) };
    }
    if (canCache) apiCache[cleanEndpoint] = { ts: now, data };
    return { ok: true, status: response.status, data };
  } catch {
    // Do not convert stale private account data to a successful live response.
    return { ok: false, status: 503, error: 'Kalshi service temporarily unavailable' };
  } finally {
    clearTimeout(timer);
  }
}
