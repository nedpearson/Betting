/**
 * Individual Kalshi account connection for verified Betting OS members.
 * Each user's API key is encrypted at rest using AES-256-GCM and stored
 * behind a Supabase RLS ownership check. This handler is READ-ONLY against Kalshi.
 * It NEVER falls back to the site owner's API credentials.
 */
import crypto from 'node:crypto';
import { requireAuth } from './_auth.js';
import { kalshiRequest } from './_kalshi.js';
import type { KalshiCredentials } from './_kalshi.js';

type CredentialsRow = {
  user_id: string;
  key_id: string;
  encrypted_key: string;
  iv: string;
  tag: string;
  updated_at: string;
};

function configuration() {
  const url = process.env.BOI_AUTH_URL?.replace(/\/$/, '');
  const apiKey = process.env.BOI_AUTH_PUBLISHABLE_KEY;
  const secret = process.env.BOI_KALSHI_ENCRYPTION_KEY;
  if (!url || !apiKey || !secret) return null;
  const key = Buffer.from(secret, 'base64');
  if (key.length !== 32) return null;
  return { url, apiKey, key };
}

async function storeRequest(
  config: NonNullable<ReturnType<typeof configuration>>,
  token: string, query: string, init: RequestInit,
): Promise<{ ok: boolean; status: number; data: any }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch(config.url + '/rest/v1/member_kalshi_connections' + query, {
      ...init,
      headers: {
        apikey: config.apiKey,
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...(init.headers || {}),
      },
      cache: 'no-store',
      signal: controller.signal,
    });
    const data = await response.json().catch(() => null);
    return { ok: response.ok, status: response.status, data };
  } catch {
    return { ok: false, status: 503, data: null };
  } finally {
    clearTimeout(timer);
  }
}

function encryptKey(plaintext: string, key: Buffer) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return {
    encrypted_key: encrypted.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
  };
}

function decryptKey(row: CredentialsRow, key: Buffer): string {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(row.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(row.tag, 'base64'));
  return Buffer.concat([
    decipher.update(Buffer.from(row.encrypted_key, 'base64')),
    decipher.final(),
  ]).toString('utf8');
}

function safeRequestBody(req: any): any {
  try {
    const raw = typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {});
    if (raw.length > 20000) return null;
    return JSON.parse(raw);
  } catch { return null; }
}

function amount(value: any, places = 4): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  if (typeof value === 'string' && !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim())) return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return n.toFixed(places);
}

function dollars(raw: any, fixed: any): string | null {
  if (fixed !== undefined && fixed !== null) return amount(fixed);
  if (typeof raw === 'number' && Number.isFinite(raw)) return amount(raw / 100);
  return null;
}

export async function handleMemberKalshi(req: any, res: any) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!['GET', 'POST', 'DELETE'].includes(req.method)) {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  const user = await requireAuth(req, res);
  if (!user) return;
  const config = configuration();
  const accessToken = req.boiVerifiedAccessToken as string | undefined;
  if (!config || !accessToken) {
    return res.status(503).json({ error: 'Individual Kalshi account storage is not configured' });
  }

  const query = '?user_id=eq.' + encodeURIComponent(user.id) +
    '&select=user_id,key_id,encrypted_key,iv,tag,updated_at&limit=1';

  if (req.method === 'DELETE') {
    const removed = await storeRequest(config, accessToken,
      '?user_id=eq.' + encodeURIComponent(user.id), { method: 'DELETE' });
    if (!removed.ok) return res.status(503).json({ error: 'Unable to unlink your Kalshi account' });
    return res.status(200).json({ success: true, connected: false });
  }

  if (req.method === 'POST') {
    const payload = safeRequestBody(req);
    const keyId = typeof payload?.key_id === 'string' ? payload.key_id.trim() : '';
    const privateKey = typeof payload?.private_key === 'string' ? payload.private_key.trim() : '';
    if (!keyId || keyId.length > 200 || privateKey.length < 50 || privateKey.length > 16000) {
      return res.status(400).json({ error: 'Enter a valid Kalshi API key ID and private key' });
    }
    let parsed: crypto.KeyObject;
    try { parsed = crypto.createPrivateKey(privateKey); }
    catch { return res.status(400).json({ error: 'Invalid PEM private key' }); }
    if (!['ed25519', 'rsa', 'rsa-pss'].includes(parsed.asymmetricKeyType || '')) {
      return res.status(400).json({ error: 'Unsupported Kalshi key type' });
    }
    // Only verify credentials by reading the requesting person's account.
    const verified = await kalshiRequest('GET', '/portfolio/balance', undefined, {
      keyId, privateKeyPem: privateKey,
    });
    if (!verified.ok) {
      return res.status(400).json({ error: 'Kalshi rejected this key or its read permissions' });
    }
    const encrypted = encryptKey(privateKey, config.key);
    const saved = await storeRequest(config, accessToken,
      '?on_conflict=user_id', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({
          user_id: user.id,
          key_id: keyId,
          ...encrypted,
          updated_at: new Date().toISOString(),
        }),
      });
    if (!saved.ok) return res.status(503).json({ error: 'Unable to securely save your Kalshi connection' });
    return res.status(200).json({
      connected: true, success: true, key_id: keyId.slice(0, 8) + '…',
      message: 'Your Kalshi account has been connected for read-only portfolio access.',
    });
  }

  const found = await storeRequest(config, accessToken, query, { method: 'GET' });
  if (!found.ok || !Array.isArray(found.data)) {
    return res.status(503).json({ error: 'Unable to read your Kalshi connection status' });
  }
  const row = found.data[0] as CredentialsRow | undefined;
  if (!row) {
    return res.status(200).json({ connected: false, status: 'unlinked' });
  }
  if (req.query?.scope !== 'portfolio') {
    return res.status(200).json({
      connected: true, status: 'linked',
      key_id: row.key_id.slice(0, 8) + '…',
      last_updated_at: row.updated_at,
    });
  }

  let creds: KalshiCredentials;
  try {
    creds = { keyId: row.key_id, privateKeyPem: decryptKey(row, config.key) };
  } catch {
    return res.status(503).json({ connected: false, error: 'Unable to decrypt your Kalshi connection. Re-link your account.' });
  }

  const [balance, positions] = await Promise.all([
    kalshiRequest('GET', '/portfolio/balance', undefined, creds),
    kalshiRequest('GET', '/portfolio/positions?count_filter=position&limit=50', undefined, creds),
  ]);

  if (!balance.ok || !positions.ok) {
    return res.status(502).json({
      connected: true, status: 'exchange_unavailable',
      error: 'Kalshi did not return a verified balance and positions. Your saved connection remains intact.',
    });
  }

  const cash = dollars(balance.data?.balance, balance.data?.balance_dollars);
  const holdingsValue = dollars(balance.data?.portfolio_value, balance.data?.portfolio_value_dollars);
  if (cash === null || holdingsValue === null || !Array.isArray(positions.data?.market_positions)) {
    return res.status(502).json({ connected: true, error: 'Unexpected Kalshi portfolio response; data not verified' });
  }

  const holdings = positions.data.market_positions.map((value: any) => {
    const p = value && typeof value === 'object' ? value : {};
    const signed = amount(p.position_fp, 2);
    const quantity = signed === null ? null : Number(signed);
    return {
      ticker: typeof p.ticker === 'string' ? p.ticker : '',
      side: quantity === null || quantity === 0 ? null : quantity < 0 ? 'NO' : 'YES',
      contracts: quantity === null ? null : amount(Math.abs(quantity), 2),
      exposure_dollars: amount(p.market_exposure_dollars),
      realized_pnl_dollars: amount(p.realized_pnl_dollars),
      fees_paid_dollars: amount(p.fees_paid_dollars),
      last_updated_ts: p.last_updated_ts || null,
    };
  }).filter((position: any) => position.contracts !== '0.00');
  return res.status(200).json({
    connected: true, status: 'verified_live',
    account: 'personal',
    key_id: row.key_id.slice(0, 8) + '…',
    available_cash: cash,
    portfolio_value: holdingsValue,
    total_equity: amount(Number(cash) + Number(holdingsValue)),
    positions: holdings,
    positions_complete: !positions.data.cursor && holdings.every((position: any) => position.contracts !== null && position.ticker !== ''),
    checked_at: new Date().toISOString(),
    source_updated_ts: balance.data?.updated_ts ?? null,
    read_only: true,
  });
}
