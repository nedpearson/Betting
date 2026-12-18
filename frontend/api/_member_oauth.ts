// Authenticated members only. The caller binds the Supabase RPC to its verified
// session and checks the action, method and same-origin POST before delegation.
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import {
  KALSHI_ISSUER, authorizationUrl, exchangeCode, kalshiClientAllowed, readPortfolio,
  refreshTokens, revokeTokens, type KalshiTokens,
} from './_client_kalshi.js';

type Client = {
  id: string; role: string; status: string; feeVersion: number; acceptedVersion: number | null; syncEnabled: boolean;
};
type RPC = (operation: string, args?: Record<string, unknown>) => Promise<any>;
type Grant =
  | { phase: 'waiting'; challenge: string }
  | { phase: 'exchanging' }
  | { phase: 'linked'; tokens: KalshiTokens; refreshingUntil?: number };
type Flow = { state: string; verifier: string; expiresAt: number; version: number };
type RecordRef = { sealed: string; revision: string };
const HOST = 'betting.bridgebox.ai';
const SITE = 'https://' + HOST;
const COOKIE = '__Host-boi-kalshi';
const TTL = 600;

function check(value: unknown): asserts value {
  if (!value) throw new Error('Connection unavailable');
}

// Separate AES-GCM keys per user and per purpose. The database never sees
// plaintext tokens; the cookie holds only a short-lived authorization flow.
function key(id: string, purpose: 'flow' | 'grant') {
  const gate = process.env.BOI_MEMBER_GATE;
  check(gate && gate.length >= 40 && id);
  return Buffer.from(hkdfSync('sha256', gate, SITE, 'kalshi:v1:' + purpose + ':' + id, 32));
}

function seal(id: string, purpose: 'flow' | 'grant', payload: Flow | Grant): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key(id, purpose), iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(payload)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url');
}

function open(id: string, purpose: 'flow' | 'grant', value: string) {
  check(typeof value === 'string' && value.length > 38 && value.length <= 40000);
  const raw = Buffer.from(value, 'base64url');
  check(raw.toString('base64url') === value);
  const decipher = createDecipheriv('aes-256-gcm', key(id, purpose), raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8'));
}

function writeCookie(res: any, value = '') {
  const current = res.getHeader?.('Set-Cookie');
  const other = Array.isArray(current) ? current : current ? [current] : [];
  res.setHeader('Set-Cookie', [...other,
    COOKIE + '=' + value + '; Path=/; Max-Age=' + (value ? TTL : 0) + '; HttpOnly; Secure; SameSite=Lax',
  ]);
}

function flowFrom(req: any, user: Client): Flow {
  const entries = String(req.headers.cookie || '').split(';').map(x => x.trim()).filter(x => x.startsWith(COOKIE + '='));
  check(entries.length === 1);
  const flow: Flow = open(user.id, 'flow', entries[0].slice(COOKIE.length + 1));
  check(flow.expiresAt > Date.now() && flow.version === user.feeVersion);
  return flow;
}

const challenge = (state: string) => createHash('sha256').update(state).digest('hex');

async function connection(rpc: RPC): Promise<RecordRef | null> {
  const row = await rpc('connection');
  check(row && !row.error);
  if (!row.sealed && !row.revision) return null;
  check(row.sealed && row.revision);
  return row;
}

// 'link' is INSERT-only without a revision. Once reserved, every state change
// uses 'rotate', which can only update the exact prior revision. Deleting a link
// invalidates pending callbacks and refreshes, even in other server instances.
async function save(rpc: RPC, id: string, grant: Grant, prior: RecordRef | null) {
  const sealed = seal(id, 'grant', grant);
  const result = prior ? await rpc('rotate', { sealed, revision: prior.revision }) : await rpc('link', { sealed });
  check(result?.success);
  const current = await connection(rpc);
  check(current?.sealed === sealed);
  return current;
}

async function disconnect(rpc: RPC, id: string) {
  const row = await rpc('unlink');
  check(row && !row.error);
  if (!row.sealed) return true;
  try {
    const grant: Grant = open(id, 'grant', row.sealed);
    if (grant.phase === 'waiting') return true;
    if (grant.phase !== 'linked') return false;
    await revokeTokens(grant.tokens);
    return !grant.refreshingUntil;
  } catch {
    // The local link is gone. Prompt the user to revoke in Connected apps.
    return false;
  }
}

async function start(rpc: RPC, user: Client, res: any) {
  const prior = await connection(rpc);
  if (prior && open(user.id, 'grant', prior.sealed).phase === 'linked') {
    return res.status(409).json({ error: 'Disconnect your existing Kalshi link first.' });
  }
  const flow: Flow = {
    state: randomBytes(32).toString('base64url'), verifier: randomBytes(32).toString('base64url'),
    expiresAt: Date.now() + TTL * 1000, version: user.feeVersion,
  };
  const url = authorizationUrl(flow.state, flow.verifier);
  await save(rpc, user.id, { phase: 'waiting', challenge: challenge(flow.state) }, prior);
  writeCookie(res, seal(user.id, 'flow', flow));
  return res.status(200).json({ url });
}

// A refresh or code exchange may finish after an unlink. Discard and attempt
// to revoke that grant instead of turning a stale write into a new connection.
async function storeTokens(rpc: RPC, id: string, tokens: KalshiTokens, prior: RecordRef) {
  try {
    return await save(rpc, id, { phase: 'linked', tokens }, prior);
  } catch {
    await revokeTokens(tokens).catch(() => {});
    throw new Error('Connection changed');
  }
}

async function callback(req: any, user: Client, rpc: RPC) {
  const url = new URL(req.url, SITE);
  const query = url.searchParams;
  const flow = flowFrom(req, user);
  check(url.origin === SITE && url.pathname === '/api/members' && !query.has('error'));
  for (const field of ['op', 'state', 'code', 'iss']) check(query.getAll(field).length === 1);
  const code = query.get('code');
  check(query.get('op') === 'callback' && query.get('iss') === KALSHI_ISSUER &&
    query.get('state') === flow.state && code);
  const row = await connection(rpc);
  check(row);
  const grant: Grant = open(user.id, 'grant', row.sealed);
  check(grant.phase === 'waiting' && grant.challenge === challenge(flow.state));
  // Consume before exchange. A replay cannot reuse this revision or cookie.
  const claimed = await save(rpc, user.id, { phase: 'exchanging' }, row);
  const tokens = await exchangeCode(code, flow.verifier);
  await storeTokens(rpc, user.id, tokens, claimed);
}

async function portfolio(rpc: RPC, id: string) {
  let row = await connection(rpc);
  if (!row) return { connected: false };
  const grant: Grant = open(id, 'grant', row.sealed);
  if (grant.phase !== 'linked') return { connected: false };
  let tokens = grant.tokens;
  if (tokens.expiresAt <= Date.now() + 30_000) {
    // Claim a short lease before redeeming a potentially single-use refresh token.
    check(tokens.refreshToken && (!grant.refreshingUntil || grant.refreshingUntil < Date.now()));
    const claimed = await save(rpc, id, { ...grant, refreshingUntil: Date.now() + 30_000 }, row);
    tokens = await refreshTokens(tokens);
    row = await storeTokens(rpc, id, tokens, claimed);
  }
  const snapshot = await readPortfolio(tokens);
  check((await connection(rpc))?.revision === row.revision);
  return { connected: true, portfolio: snapshot };
}

export async function memberOAuth(req: any, res: any, op: string, user: Client, rpc: RPC) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  const isCallback = op === 'callback';
  const redirect = (connected: boolean) => {
    res.setHeader('Location', connected ? '/?kalshi=connected' : '/?kalshi=failed');
    return res.status(303).end();
  };
  if (isCallback) writeCookie(res);
  const production = req.headers.host === HOST &&
    (!req.headers['x-forwarded-proto'] || req.headers['x-forwarded-proto'] === 'https') &&
    (!process.env.VERCEL_ENV || process.env.VERCEL_ENV === 'production');
  const approved = user.syncEnabled && kalshiClientAllowed(user.id) && user.status === 'active' &&
    Number.isSafeInteger(user.feeVersion) && user.feeVersion > 0 && user.acceptedVersion === user.feeVersion;
  if (!production || user.role !== 'client' || (op !== 'disconnect' && !approved)) {
    return isCallback ? redirect(false) : res.status(403).json({ error: 'Kalshi linking is unavailable.' });
  }
  try {
    if (isCallback) {
      await callback(req, user, rpc);
      return redirect(true);
    }
    if (op === 'disconnect') {
      writeCookie(res);
      return res.status(200).json({ revoked: await disconnect(rpc, user.id) });
    }
    if (op === 'connect') return await start(rpc, user, res);
    if (op === 'portfolio') return res.status(200).json(await portfolio(rpc, user.id));
    return res.status(400).json({ error: 'Unknown account action.' });
  } catch {
    return isCallback ? redirect(false) :
      res.status(503).json({ error: 'Kalshi sync unavailable. Retry or disconnect and reconnect.' });
  }
}
