import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  authConfigured, authProvider, clearSessionCookies, errorMessage,
  formatCookie, readCookie, requestOriginAllowed, requireAuth, revokeSession, setSessionCookies,
} from './_auth.js';
import { handleWatchlist } from './_watchlist.js';
import { handleMemberKalshi } from './_member_kalshi.js';

const PUBLIC_URL = process.env.BOI_PUBLIC_URL || 'https://betting.bridgebox.ai';
const GOOGLE_TRANSACTION_SECONDS = 10 * 60;
const GOOGLE_TRANSACTION_CONTEXT = 'boi:google-pkce:v1';

type GoogleConfiguration = { key: Buffer; origin: string; authorizeUrl: URL };
type GoogleTransaction = { state: string; verifier: string; origin: string; issued: number; adult: true };

function googleCookieName(): string {
  return process.env.NODE_ENV === 'production' ? '__Host-boi_google' : 'boi_google';
}

function clearGoogleCookie(): string {
  return formatCookie(googleCookieName(), '', 0);
}

function googleConfiguration(req: any): GoogleConfiguration | null {
  try {
    const secret = process.env.BOI_AUTH_OAUTH_SECRET || '';
    if (!/^[A-Za-z0-9+/]{43}=$/.test(secret)) return null;
    const key = Buffer.from(secret, 'base64');
    if (key.length !== 32 || key.toString('base64') !== secret) return null;
    const site = new URL(PUBLIC_URL);
    const provider = new URL(process.env.BOI_AUTH_URL || '');
    if (site.username || site.password || site.search || site.hash || !['', '/'].includes(site.pathname)) return null;
    if (provider.username || provider.password || provider.search || provider.hash ||
      !['', '/'].includes(provider.pathname)) return null;
    if (!['https:', 'http:'].includes(site.protocol) || !['https:', 'http:'].includes(provider.protocol)) return null;
    if (process.env.NODE_ENV === 'production' && (site.protocol !== 'https:' || provider.protocol !== 'https:')) return null;
    // Never build an OAuth callback from Host, forwarded headers, or a caller's redirect URL.
    // A preview needs its own explicitly configured public origin and approved redirect.
    if (String(req.headers?.host || '').toLowerCase() !== site.host.toLowerCase()) return null;
    return { key, origin: site.origin, authorizeUrl: new URL('/auth/v1/authorize', provider.origin) };
  } catch { return null; }
}

async function googleAvailable(req: any): Promise<boolean> {
  if (!googleConfiguration(req)) return false;
  const settings = await authProvider('/settings');
  return settings.ok && settings.body?.external?.google === true;
}

function sealGoogleTransaction(transaction: GoogleTransaction, config: GoogleConfiguration): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', config.key, iv);
  cipher.setAAD(Buffer.from(GOOGLE_TRANSACTION_CONTEXT + ':' + config.origin));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(transaction), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
}

function readGoogleTransaction(req: any, config: GoogleConfiguration): GoogleTransaction | null {
  try {
    const value = readCookie(req, googleCookieName());
    if (!value || value.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
    const sealed = Buffer.from(value, 'base64url');
    if (sealed.length < 29) return null;
    const decipher = createDecipheriv('aes-256-gcm', config.key, sealed.subarray(0, 12));
    decipher.setAAD(Buffer.from(GOOGLE_TRANSACTION_CONTEXT + ':' + config.origin));
    decipher.setAuthTag(sealed.subarray(12, 28));
    const transaction = JSON.parse(Buffer.concat([
      decipher.update(sealed.subarray(28)), decipher.final(),
    ]).toString('utf8'));
    if (transaction.origin !== config.origin || transaction.adult !== true ||
      !Number.isSafeInteger(transaction.issued) || transaction.issued > Date.now() ||
      Date.now() - transaction.issued >= GOOGLE_TRANSACTION_SECONDS * 1000 ||
      !/^[A-Za-z0-9_-]{43}$/.test(transaction.state) ||
      !/^[A-Za-z0-9_-]{43}$/.test(transaction.verifier)) return null;
    return transaction;
  } catch { return null; }
}

function googleReturn(res: any, failed = false): any {
  // An explicit empty fragment prevents a provider's error fragment being inherited.
  res.setHeader('Location', failed ? '/?auth_error=google#' : '/#');
  return res.status(303).end();
}

async function googleCallback(req: any, res: any) {
  res.setHeader('Referrer-Policy', 'no-referrer');
  const config = googleConfiguration(req);
  const transaction = config && readGoogleTransaction(req, config);
  const state = req.query?.state;
  if (!authConfigured() || !transaction || typeof state !== 'string' ||
    !/^[A-Za-z0-9_-]{43}$/.test(state) ||
    !timingSafeEqual(Buffer.from(state), Buffer.from(transaction.state))) {
    // Do not disturb an existing session or an unrelated pending transaction.
    return googleReturn(res, true);
  }

  // Consume this browser's transaction on either outcome. Supabase additionally
  // enforces code/verifier binding, expiry, and single-use authorization codes.
  res.setHeader('Set-Cookie', [clearGoogleCookie()]);
  const code = req.query?.code;
  if (req.query?.error || typeof code !== 'string' || !code || code.length > 2048) {
    return googleReturn(res, true);
  }
  const exchanged = await authProvider('/token?grant_type=pkce', {
    method: 'POST',
    body: JSON.stringify({ auth_code: code, code_verifier: transaction.verifier }),
  });
  if (!exchanged.ok || !exchanged.body?.access_token || !exchanged.body?.refresh_token) {
    return googleReturn(res, true);
  }
  const identity = await authProvider('/user', {
    method: 'GET',
    headers: { Authorization: 'Bearer ' + exchanged.body.access_token },
  });
  if (!identity.ok || !identity.body?.id || !validEmail(identity.body.email) ||
    !(identity.body.email_confirmed_at || identity.body.confirmed_at) ||
    !Array.isArray(identity.body.identities) ||
    !identity.body.identities.some((item: any) => item?.provider === 'google')) {
    await authProvider('/logout', {
      method: 'POST', headers: { Authorization: 'Bearer ' + exchanged.body.access_token },
    });
    return googleReturn(res, true);
  }
  // Roles are still assigned only by requireAuth from the verified UUID. No
  // Google profile, email, URL, or caller-supplied token can grant owner access.
  setSessionCookies(res, exchanged.body, [clearGoogleCookie()]);
  return googleReturn(res);
}

function validEmail(value: unknown): value is string {
  return typeof value === 'string' && value.length < 255 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

function bodyOf(req: any): any {
  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    return body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  } catch { return {}; }
}

export default async function handler(req: any, res: any) {
  if (req.query?.resource === 'watchlist') return handleWatchlist(req, res);
  if (req.query?.resource === 'kalshi') return handleMemberKalshi(req, res);
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method === 'GET' && req.query?.action === 'google-callback') return googleCallback(req, res);
  if (!authConfigured()) {
    return res.status(503).json({ error: 'Public sign-in is not configured yet' });
  }

  if (req.method === 'GET') {
    if (req.query?.action === 'providers') {
      return res.status(200).json({ google: { available: await googleAvailable(req) } });
    }
    const user = await requireAuth(req, res);
    if (!user) return;
    return res.status(200).json({ user });
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!requestOriginAllowed(req)) return res.status(403).json({ error: 'Invalid request origin' });

  const body = bodyOf(req);
  const action = String(body.action || '');
  if (action === 'google-start') {
    if (body.is_adult !== true) {
      return res.status(400).json({ error: 'Confirm that you are at least 18 years old to continue with Google.' });
    }
    const config = googleConfiguration(req);
    if (!config || !await googleAvailable(req)) {
      return res.status(503).json({ error: 'Google sign-in is not available yet. Use email and password.' });
    }
    const transaction: GoogleTransaction = {
      state: randomBytes(32).toString('base64url'), verifier: randomBytes(32).toString('base64url'),
      origin: config.origin, issued: Date.now(), adult: true,
    };
    const callback = new URL('/api/auth', config.origin);
    callback.searchParams.set('action', 'google-callback');
    callback.searchParams.set('state', transaction.state);
    config.authorizeUrl.searchParams.set('provider', 'google');
    config.authorizeUrl.searchParams.set('redirect_to', callback.toString());
    config.authorizeUrl.searchParams.set('code_challenge', createHash('sha256').update(transaction.verifier).digest('base64url'));
    config.authorizeUrl.searchParams.set('code_challenge_method', 's256');
    config.authorizeUrl.searchParams.set('prompt', 'select_account');
    res.setHeader('Set-Cookie', [formatCookie(googleCookieName(), sealGoogleTransaction(transaction, config), GOOGLE_TRANSACTION_SECONDS)]);
    return res.status(200).json({ url: config.authorizeUrl.toString() });
  }
  if (action === 'logout') {
    await revokeSession(req);
    clearSessionCookies(res, [clearGoogleCookie()]);
    return res.status(200).json({ success: true });
  }

  if (action === 'signup' || action === 'login' || action === 'forgot') {
    if (!validEmail(body.email)) return res.status(400).json({ error: 'Enter a valid email address' });
    const email = body.email.trim().toLowerCase();
    if (action === 'signup' && body.is_adult !== true) {
      return res.status(400).json({ error: 'You must confirm you are at least 18 years old to register.' });
    }
    if (action === 'forgot') {
      const response = await authProvider('/recover?redirect_to=' + encodeURIComponent(PUBLIC_URL), {
        method: 'POST',
        body: JSON.stringify({ email }),
      });
      if (!response.ok) {
        // Do not expose whether a user exists, but never claim success after a provider failure.
        return res.status(503).json({ error: 'Password recovery email could not be delivered. Try again later.' });
      }
      return res.status(200).json({ success: true, message: 'If the account exists, a reset link has been sent.' });
    }
    if (typeof body.password !== 'string' || body.password.length < 8 || body.password.length > 128) {
      return res.status(400).json({ error: 'Password must be 8–128 characters' });
    }

    const response = await authProvider(
      action === 'signup' ? '/signup?redirect_to=' + encodeURIComponent(PUBLIC_URL) : '/token?grant_type=password',
      { method: 'POST', body: JSON.stringify({ email, password: body.password }) },
    );
    if (!response.ok) return res.status(response.status >= 500 ? 503 : 400).json({ error: errorMessage(response.body) });

    if (response.body?.access_token && response.body?.refresh_token) {
      setSessionCookies(res, response.body, [clearGoogleCookie()]);
      return res.status(200).json({ success: true, authenticated: true });
    }
    return res.status(200).json({
      success: true,
      authenticated: false,
      message: 'Check your email to confirm your account, then sign in.',
    });
  }

  // Never establish an application session from caller-supplied email-link tokens.
  // A link can belong to a different person. Only password login and the bound
  // server-side Google PKCE callback can establish an application session.
  if (action === 'reset') {
    if (!validEmail(body.email)) {
      return res.status(400).json({ error: 'Enter the email address this reset link was sent to' });
    }
    const accessToken = typeof body.access_token === 'string' ? body.access_token : '';
    if (!accessToken) return res.status(400).json({ error: 'Invalid email link' });
    if (typeof body.password !== 'string' || body.password.length < 8 || body.password.length > 128) {
      return res.status(400).json({ error: 'New password must be 8–128 characters' });
    }

    const user = await authProvider('/user', {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + accessToken },
    });
    if (!user.ok || !user.body?.id || !(user.body?.email_confirmed_at || user.body?.confirmed_at)) {
      return res.status(401).json({ error: 'The email link has expired or cannot be verified' });
    }
    if (String(user.body.email || '').trim().toLowerCase() !== body.email.trim().toLowerCase()) {
      return res.status(400).json({ error: 'Enter the email address this reset link was sent to' });
    }

    const changed = await authProvider('/user', {
      method: 'PUT',
      headers: { Authorization: 'Bearer ' + accessToken },
      body: JSON.stringify({ password: body.password }),
    });
    if (!changed.ok) return res.status(400).json({ error: errorMessage(changed.body) });

    // Discard the email-link session after changing the password. Do not adopt it,
    // rotate its refresh token, or replace the browser's identity with the link's owner.
    await authProvider('/logout', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + accessToken },
    });
    clearSessionCookies(res, [clearGoogleCookie()]);
    return res.status(200).json({
      success: true,
      authenticated: false,
      message: 'Password updated. Sign in with your email and new password.',
    });
  }

  return res.status(400).json({ error: 'Unknown authentication action' });
}
