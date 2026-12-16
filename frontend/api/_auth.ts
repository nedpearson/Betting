/**
 * Betting Intelligence OS — verified, per-visitor authentication.
 * Dedicated Supabase Auth project required. No service-role key in this app.
 * Production env: BOI_AUTH_URL, BOI_AUTH_PUBLISHABLE_KEY, BOI_OWNER_USER_ID.
 */
const ACCESS_COOKIE = 'boi_access';
const REFRESH_COOKIE = 'boi_refresh';

type AuthIdentity = {
  id: string;
  email?: string;
  email_confirmed_at?: string | null;
  confirmed_at?: string | null;
};

export interface VerifiedUser {
  id: string;
  email: string;
  role: 'owner' | 'viewer';
}

function configuration() {
  const url = process.env.BOI_AUTH_URL?.replace(/\/$/, '');
  const key = process.env.BOI_AUTH_PUBLISHABLE_KEY;
  if (!url || !key) return null;
  if (process.env.NODE_ENV === 'production' && !url.startsWith('https://')) return null;
  return { url, key };
}

export function authConfigured(): boolean {
  return configuration() !== null;
}

export async function authProvider(
  path: string,
  init: RequestInit = {},
): Promise<{ ok: boolean; status: number; body: any }> {
  const config = configuration();
  if (!config) return { ok: false, status: 503, body: { error: 'Authentication is not configured' } };
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), 8000);
  try {
    const response = await fetch(config.url + '/auth/v1' + path, {
      ...init,
      headers: {
        apikey: config.key,
        'Content-Type': 'application/json',
        ...(init.headers || {}),
      },
      signal: timeout.signal,
      cache: 'no-store',
    });
    const body = await response.json().catch(() => ({}));
    return { ok: response.ok, status: response.status, body };
  } catch {
    return { ok: false, status: 503, body: { error: 'Authentication provider unavailable' } };
  } finally {
    clearTimeout(timer);
  }
}

export function errorMessage(body: any): string {
  return String(body?.msg || body?.error_description || body?.message || body?.error || 'Authentication failed');
}

export function readCookie(req: any, name: string): string | null {
  const header = String(req.headers?.cookie || '');
  const entry = header.split(';').map((v) => v.trim()).find((v) => v.startsWith(name + '='));
  if (!entry) return null;
  try { return decodeURIComponent(entry.slice(name.length + 1)); } catch { return null; }
}

export function formatCookie(name: string, value: string, maxAge: number): string {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return name + '=' + encodeURIComponent(value) + '; Path=/; HttpOnly; SameSite=Lax' + secure +
    '; Max-Age=' + maxAge;
}

export function setSessionCookies(res: any, session: any, additionalCookies: string[] = []): void {
  const accessToken = String(session?.access_token || '');
  const refreshToken = String(session?.refresh_token || '');
  if (!accessToken || !refreshToken) throw new Error('Provider did not return a complete session');
  const expiresIn = Math.min(3600, Math.max(60, Number(session?.expires_in) || 3600));
  res.setHeader('Set-Cookie', [
    formatCookie(ACCESS_COOKIE, accessToken, expiresIn),
    formatCookie(REFRESH_COOKIE, refreshToken, 60 * 60 * 24 * 30),
    ...additionalCookies,
  ]);
}

export function clearSessionCookies(res: any, additionalCookies: string[] = []): void {
  res.setHeader('Set-Cookie', [
    formatCookie(ACCESS_COOKIE, '', 0),
    formatCookie(REFRESH_COOKIE, '', 0),
    ...additionalCookies,
  ]);
}

// Revoke the remote session when possible; clearing cookies is not a substitute for provider revocation.
export async function revokeSession(req: any): Promise<void> {
  const accessToken = readCookie(req, ACCESS_COOKIE);
  if (!accessToken) return;
  await authProvider('/logout', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + accessToken },
  });
}

export function requestOriginAllowed(req: any): boolean {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return true;
  const origin = String(req.headers?.origin || '');
  const host = String(req.headers?.host || '');
  if (!origin || !host) return false;
  try {
    const parsed = new URL(origin);
    return parsed.host === host && ['https:', 'http:'].includes(parsed.protocol) &&
      (parsed.protocol === 'https:' || process.env.NODE_ENV !== 'production');
  } catch {
    return false;
  }
}

async function lookupIdentity(accessToken: string): Promise<AuthIdentity | null> {
  const r = await authProvider('/user', {
    method: 'GET',
    headers: { Authorization: 'Bearer ' + accessToken },
  });
  if (!r.ok || !r.body?.id) return null;
  return r.body as AuthIdentity;
}

function publicIdentity(identity: AuthIdentity): VerifiedUser {
  const ownerId = process.env.BOI_OWNER_USER_ID || '';
  return {
    id: identity.id,
    email: identity.email || '',
    role: ownerId && identity.id === ownerId ? 'owner' : 'viewer',
  };
}

export async function resolveIdentity(req: any, res: any): Promise<VerifiedUser | null> {
  const access = readCookie(req, ACCESS_COOKIE);
  if (access) {
    const found = await lookupIdentity(access);
    if (found && (found.email_confirmed_at || found.confirmed_at)) {
      req.boiVerifiedAccessToken = access;
      return publicIdentity(found);
    }
  }

  const refresh = readCookie(req, REFRESH_COOKIE);
  if (!refresh) return null;
  const rotated = await authProvider('/token?grant_type=refresh_token', {
    method: 'POST',
    body: JSON.stringify({ refresh_token: refresh }),
  });
  if (!rotated.ok || !rotated.body?.access_token) {
    clearSessionCookies(res);
    return null;
  }

  const identity = await lookupIdentity(rotated.body.access_token);
  if (!identity || !(identity.email_confirmed_at || identity.confirmed_at)) return null;
  setSessionCookies(res, rotated.body);
  req.boiVerifiedAccessToken = rotated.body.access_token;
  return publicIdentity(identity);
}

export async function requireAuth(req: any, res: any, ownerOnly = false): Promise<VerifiedUser | null> {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!authConfigured()) {
    res.status(503).json({ error: 'Sign-in provider not configured; access disabled' });
    return null;
  }
  if (!requestOriginAllowed(req)) {
    res.status(403).json({ error: 'Invalid request origin' });
    return null;
  }
  const identity = await resolveIdentity(req, res);
  if (!identity) {
    res.status(401).json({ error: 'Sign in to continue' });
    return null;
  }
  if (ownerOnly && identity.role !== 'owner') {
    res.status(403).json({ error: 'This operation is restricted to the site owner' });
    return null;
  }
  return identity;
}

export async function requireOwner(req: any, res: any): Promise<VerifiedUser | null> {
  return requireAuth(req, res, true);
}
