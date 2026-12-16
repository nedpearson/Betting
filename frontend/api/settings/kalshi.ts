import { requireOwner } from '../_auth.js';
import { getKalshiCredentials, kalshiRequest, normalizePrivateKeyPem } from '../_kalshi.js';
import { accountNumber } from '../_portfolio_mapping.js';

function verifiedBalance(data: any): { balance_dollars: string; portfolio_value_dollars: string } | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const dollars = (field: string): string | null => {
    const fixed = data[`${field}_dollars`];
    // A present malformed dollar field must not fall back to a legacy value.
    if (fixed !== undefined) {
      return typeof fixed === 'string' && accountNumber(fixed) !== null ? fixed.trim() : null;
    }
    const cents = data[field];
    return typeof cents === 'number' && Number.isSafeInteger(cents) ? (cents / 100).toFixed(2) : null;
  };
  const balance_dollars = dollars('balance');
  const portfolio_value_dollars = dollars('portfolio_value');
  return balance_dollars === null || portfolio_value_dollars === null
    ? null : { balance_dollars, portfolio_value_dollars };
}

export default async function handler(req: any, res: any) {
  if (!await requireOwner(req, res)) return;
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
  res.setHeader('Surrogate-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  if (req.method === 'GET') {
    const creds = getKalshiCredentials(req);
    if (!creds) {
      return res.status(200).json({
        connected: false,
        key_id: '',
        balance: null,
        mode: 'unauthenticated',
        message: 'No Kalshi credentials configured.',
      });
    }

    const result = await kalshiRequest('GET', '/portfolio/balance', undefined, creds);
    const amounts = result.ok ? verifiedBalance(result.data) : null;
    if (amounts) {
      const b = result.data;
      const maskedKey = `${creds.keyId.slice(0, 8)}...${creds.keyId.slice(-4)}`;
      return res.status(200).json({
        connected: true,
        key_id: maskedKey,
        balance: b,
        ...amounts,
        mode: 'live',
        verified_at: new Date().toISOString(),
      });
    }

    const maskedKey = `${creds.keyId.slice(0, 8)}...${creds.keyId.slice(-4)}`;
    // This GET is a status document. Its consumers clear a prior connection only
    // on HTTP 200; HTTP 401 means the app session expired, not a Kalshi failure.
    return res.status(200).json({
      connected: false,
      key_id: maskedKey,
      balance: null,
      error: result.ok ? 'Kalshi returned incomplete or invalid balance data.' : (result.error || 'Kalshi account could not be verified.'),
      mode: [400, 401, 403].includes(result.status) ? 'unauthenticated' : 'unavailable',
    });
  }

  if (req.method === 'POST') {
    const { key_id, private_key } = req.body || {};
    if (typeof key_id !== 'string' || !key_id.trim() || typeof private_key !== 'string' || !private_key.trim()) {
      return res.status(400).json({
        success: false,
        connected: false,
        error: 'Key ID and Private Key are required',
      });
    }

    const privKey = normalizePrivateKeyPem(private_key);

    const testCreds = { keyId: key_id.trim(), privateKeyPem: privKey };
    const result = await kalshiRequest('GET', '/portfolio/balance', undefined, testCreds);

    const amounts = result.ok ? verifiedBalance(result.data) : null;
    if (amounts) {
      const b = result.data;
      return res.status(200).json({
        success: true,
        connected: true,
        key_id: `${testCreds.keyId.slice(0, 8)}...`,
        balance: b.balance,
        balance_dollars: amounts.balance_dollars,
        message: 'Kalshi account authenticated successfully with exchange!',
      });
    }

    const failureStatus = result.ok ? 502 : ([400, 401, 403, 429].includes(result.status) ? result.status : 503);
    return res.status(failureStatus).json({
      success: false,
      connected: false,
      error: result.ok ? 'Kalshi returned incomplete or invalid balance data.' : (result.error || 'Kalshi account could not be verified.'),
    });
  }

  return res.status(405).json({ error: 'Method not allowed' });
}