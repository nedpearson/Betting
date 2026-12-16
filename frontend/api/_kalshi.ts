/**
 * Authoritative, Cryptographic Kalshi Client for Vercel Serverless Functions.
 *
 * Signs requests with Ed25519 or RSA-PSS per the Kalshi Trade API v2 specification.
 * Caches unauthenticated public GETs; credential checks always reach the exchange.
 */

import crypto from 'crypto';

export interface KalshiCredentials {
  keyId: string;
  privateKeyPem: string;
}

export function getKalshiCredentials(req?: any): KalshiCredentials | null {
  const envKeyId = process.env.KALSHI_KEY_ID || process.env.BOI_KALSHI_KEY_ID;
  const envPrivKey = process.env.KALSHI_PRIVATE_KEY || process.env.BOI_KALSHI_PRIVATE_KEY;

  const headerKeyId = req?.headers?.['x-kalshi-key-id'] as string;
  const headerPrivKey = req?.headers?.['x-kalshi-private-key'] as string;

  const bodyKeyId = req?.body?.key_id;
  const bodyPrivKey = req?.body?.private_key;

  const keyId = (headerKeyId || bodyKeyId || envKeyId || '').trim();
  let privKey = (headerPrivKey || bodyPrivKey || envPrivKey || '').trim();

  if (!keyId || !privKey) {
    return null;
  }

  return { keyId, privateKeyPem: normalizePrivateKeyPem(privKey) };
}

/**
 * Accept PEM keys pasted with literal "\n" escapes (common in env vars) and bare
 * base64 bodies. Keys that already carry any PEM header (including Kalshi's
 * "BEGIN RSA PRIVATE KEY") are left as-is.
 */
export function normalizePrivateKeyPem(raw: string): string {
  const pem = raw.trim().replace(/\\n/g, '\n');
  return pem.includes('-----BEGIN ') ? pem : `-----BEGIN PRIVATE KEY-----\n${pem}\n-----END PRIVATE KEY-----`;
}

/**
 * Kalshi accepts Ed25519 signatures and RSA-PSS (SHA-256, salt = digest length).
 * Plain crypto.sign(null, ..., rsaKey) produces PKCS#1 v1.5, which Kalshi rejects with 401.
 */
export function kalshiSignature(message: Buffer, key: crypto.KeyObject): Buffer {
  if (key.asymmetricKeyType === 'ed25519') return crypto.sign(null, message, key);
  if (key.asymmetricKeyType === 'rsa' || key.asymmetricKeyType === 'rsa-pss') {
    return crypto.sign('sha256', message, {
      key,
      padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
      saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST,
    });
  }
  throw new Error(`Unsupported Kalshi signing key type: ${key.asymmetricKeyType || 'unknown'}`);
}

export function signKalshiHeaders(
  method: string,
  path: string,
  keyId: string,
  privateKeyPem: string
): Record<string, string> {
  const timestamp = Date.now().toString();
  const cleanPath = path.startsWith('/trade-api/v2') ? path : `/trade-api/v2${path}`;
  // Kalshi requires the signature message to contain the path without query string
  const pathWithoutQuery = cleanPath.split('?')[0];
  const msg = Buffer.from(timestamp + method.toUpperCase() + pathWithoutQuery);

  try {
    const key = crypto.createPrivateKey(privateKeyPem);
    const sig = kalshiSignature(msg, key).toString('base64');

    return {
      'Content-Type': 'application/json',
      'KALSHI-ACCESS-KEY': keyId,
      'KALSHI-ACCESS-SIGNATURE': sig,
      'KALSHI-ACCESS-TIMESTAMP': timestamp,
    };
  } catch (err: any) {
    throw new Error(`Kalshi signature error: ${err.message}`);
  }
}

// Public responses only. Account data and credential verification must not share this cache.
interface CacheEntry {
  ts: number;
  data: any;
}
const apiCache: Record<string, CacheEntry> = {};

function safeUpstreamError(data: any): { error_code?: string; error_details?: string } {
  const error = data?.error && typeof data.error === 'object' ? data.error : data;
  // Keep bounded protocol identifiers, never arbitrary text, headers, PEMs, UUIDs, or signatures.
  const code = typeof error?.code === 'string' && /^[a-z][a-z_]{0,63}$/.test(error.code) ? error.code : undefined;
  const details = typeof error?.details === 'string' && /^[A-Z][A-Z_]{0,63}$/.test(error.details) ? error.details : undefined;
  return { ...(code ? { error_code: code } : {}), ...(details ? { error_details: details } : {}) };
}

export async function kalshiRequest(
  method: string,
  endpoint: string,
  body?: any,
  creds?: KalshiCredentials | null
): Promise<{ ok: boolean; status: number; data?: any; error?: string; error_code?: string; error_details?: string }> {
  const cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const url = `https://api.elections.kalshi.com/trade-api/v2${cleanEndpoint}`;
  const isGet = method.toUpperCase() === 'GET';
  const canCache = isGet && !creds && !/^\/portfolio(?:\/|$)/.test(cleanEndpoint.split('?')[0]);
  const cacheKey = `${cleanEndpoint}`;
  const now = Date.now();

  // Return only unauthenticated public responses from the 10-second cache.
  if (canCache && apiCache[cacheKey] && now - apiCache[cacheKey].ts < 10000) {
    return { ok: true, status: 200, data: apiCache[cacheKey].data };
  }

  let headers: Record<string, string> = { 'Content-Type': 'application/json' };

  if (creds) {
    try {
      const signed = signKalshiHeaders(method, `/trade-api/v2${cleanEndpoint}`, creds.keyId, creds.privateKeyPem);
      headers = { ...headers, ...signed };
    } catch (e: any) {
      return { ok: false, status: 400, error: e.message };
    }
  }

  try {
    const resp = await fetch(url, {
      method: method.toUpperCase(),
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });

    const data = await resp.json().catch(() => ({}));

    if (resp.status === 429) {
      return { ok: false, status: 429, error: 'Exchange rate limit: try again shortly', ...safeUpstreamError(data) };
    }

    if (!resp.ok) {
      const errMsg = typeof data.error === 'object' ? data.error?.message : (data.error || data.message);
      return {
        ok: false,
        status: resp.status,
        data,
        error: errMsg || `Kalshi HTTP ${resp.status}`,
        ...safeUpstreamError(data),
      };
    }

    // Authenticated results are never cached, even when the endpoint is public.
    if (canCache) {
      apiCache[cacheKey] = { ts: now, data };
    }

    return { ok: true, status: resp.status, data };
  } catch (err: any) {
    return { ok: false, status: 500, error: `Network/Gateway error: ${err.message}` };
  }
}
