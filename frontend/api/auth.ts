import {
  authConfigured, authProvider, clearSessionCookies, errorMessage,
  requestOriginAllowed, requireAuth, revokeSession, setSessionCookies,
} from './_auth.js';
import { handleWatchlist } from './_watchlist.js';
import { handleMemberKalshi } from './_member_kalshi.js';

const PUBLIC_URL = process.env.BOI_PUBLIC_URL || 'https://betting.bridgebox.ai';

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
  if (!authConfigured()) {
    return res.status(503).json({ error: 'Public sign-in is not configured yet' });
  }

  if (req.method === 'GET') {
    const user = await requireAuth(req, res);
    if (!user) return;
    return res.status(200).json({ user });
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!requestOriginAllowed(req)) return res.status(403).json({ error: 'Invalid request origin' });

  const body = bodyOf(req);
  const action = String(body.action || '');
  if (action === 'logout') {
    await revokeSession(req);
    clearSessionCookies(res);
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
      setSessionCookies(res, response.body);
      return res.status(200).json({ success: true, authenticated: true });
    }
    return res.status(200).json({
      success: true,
      authenticated: false,
      message: 'Check your email to confirm your account, then sign in.',
    });
  }

  // Never establish an application session from caller-supplied email-link tokens.
  // A link can belong to a different person; password sign-in is the only session entry point.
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
    clearSessionCookies(res);
    return res.status(200).json({
      success: true,
      authenticated: false,
      message: 'Password updated. Sign in with your email and new password.',
    });
  }

  return res.status(400).json({ error: 'Unknown authentication action' });
}
