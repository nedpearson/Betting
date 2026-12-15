/**
 * Kalshi signed API client.
 *
 * IMPORTANT: Authenticated responses are NEVER shared or cached between visitors.
 * Responses are only returned to the caller that signed the request.
 * Supports Ed25519 and RSA-PSS keys per Kalshi's current API documentation.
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
  let privKey = String(headerPrivKey || bodyPrivKey || envPrivKey || '').trim();
  if (!keyId || !privKey) return null;
  if (!privKey.includes('-----BEGIN')) {
    privKey = '-----BEGIN PRIVATE KEY-----\n' + privKey + '\n-----END PRIVATE KEY-----';
  }
  return { keyId, privateKeyPem: privKey };
}

export function signKalshiHeaders(
  method: string, path: string, keyId: string, privateKeyPem: string
): Record<string, string> {
  const timestamp = Date.now().toString();
  const cleanPath = (path.startsWith('/trade-api/v2') ? path : '/trade-api/v2' + path).split('?')[0];
  const message = Buffer.from(timestamp + method.toUpperCase() + cleanPath);
  const key = crypto.createPrivateKey(privateKeyPem);
  let signature: Buffer;
  if (key.asymmetricKeyType === 'ed25519') {
    signature = crypto.sign(null, message, key);
  } else if (key.asymmetricKeyType === 'rsa' || key.asymmetricKeyType === 'rsa-pss') {
    signature = crypto.sign('sha256', message, {
      key,
      padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
      saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST,
    });
  } else {
    throw new Error('Unsupported Kalshi signing key type');
  }

  return {
    'Content-Type': 'application/json',
    'KALSHI-ACCESS-KEY': keyId,
    'KALSHI-ACCESS-SIGNATURE': signature.toString('base64'),
    'KALSHI-ACCESS-TIMESTAMP': timestamp,
  };
}

export async function kalshiRequest(
  method: string, endpoint: string, body?: any, creds?: KalshiCredentials | null
): Promise<{ ok: boolean; status: number; data?: any; error?: string }> {
  const cleanEndpoint = endpoint.startsWith('/') ? endpoint : '/' + endpoint;
  const host = 'https://external-api.kalshi.com';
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
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        error: String(data?.error?.message || data?.message || data?.error || 'Kalshi request rejected'),
        data,
      };
    }
    return { ok: true, status: response.status, data };
  } catch {
    // Do not convert stale private account data to a successful live response.
    return { ok: false, status: 503, error: 'Kalshi service temporarily unavailable' };
  } finally {
    clearTimeout(timer);
  }
}
