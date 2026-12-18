// Server only. No trade key, owner credential or client-selected endpoint is used.
// https://docs.kalshi.com/getting_started/mcp and Kalshi's OAuth discovery metadata.
import { createHash } from 'node:crypto';

export const KALSHI_ISSUER = 'https://api.elections.kalshi.com';
const RESOURCE = KALSHI_ISSUER + '/mcp';
const SCOPE = 'read::mcp_portfolio';
const CLIENT = 'https://betting.bridgebox.ai/kalshi-client.json';
const CALLBACK = 'https://betting.bridgebox.ai/api/members?op=callback';
const PROTOCOL = '2025-11-25';
const UNAVAILABLE = 'Kalshi portfolio unavailable. Retry or reconnect through Kalshi.';

export interface KalshiTokens {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number; // epoch milliseconds
}

export interface ClientPortfolio {
  syncedAt: string;
  balanceCents: number | null;
  portfolioValueCents: number | null;
  positions: { ticker: string; side: 'yes' | 'no'; quantity: number }[];
  partial: boolean;
}

// Deployment opt-in only after Kalshi authorizes the client integration.
export function kalshiClientEnabled(): boolean {
  return process.env.KALSHI_CLIENT_SYNC === 'true';
}

const memberId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Check the authenticated app user ID, never a value supplied in the request.
// One malformed entry closes the entire pilot. Only the literal "all" opens it.
export function kalshiClientAllowed(id: string): boolean {
  if (!kalshiClientEnabled() || typeof id !== 'string' || !memberId.test(id)) return false;
  const pilot = process.env.KALSHI_CLIENT_PILOT_IDS;
  if (!pilot) return false;
  if (pilot === 'all') return true;
  const ids = pilot.split(',').map(value => value.trim().toLowerCase());
  return ids.every(value => memberId.test(value)) && ids.includes(id.toLowerCase());
}

function requireEnabled() {
  if (!kalshiClientEnabled()) throw new Error('Client portfolio sync is disabled.');
}

function requireValue(condition: unknown): asserts condition {
  if (!condition) throw new Error(UNAVAILABLE);
}

function validSecret(value: unknown): value is string {
  return typeof value === 'string' && /^[!-~]{1,16384}$/.test(value);
}

export function authorizationUrl(state: string, verifier: string): string {
  requireEnabled();
  requireValue(/^[A-Za-z0-9_-]{32,128}$/.test(state) && /^[A-Za-z0-9._~-]{43,128}$/.test(verifier));
  const query = new URLSearchParams({
    client_id: CLIENT,
    redirect_uri: CALLBACK,
    response_type: 'code',
    resource: RESOURCE,
    scope: SCOPE,
    state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  });
  return 'https://kalshi.com/oauth/authorize?' + query;
}

// Never follow a redirect with an access token, cache private data or surface
// provider text (including token-exchange errors) in the dashboard or logs.
async function post(url: string, body: string | URLSearchParams, headers: Record<string, string>,
                    signal: AbortSignal, expectJSON = true, requestId?: number) {
  try {
    const res = await fetch(url, {
      method: 'POST', redirect: 'error', cache: 'no-store', headers, body, signal,
    });
    if (!res.ok || !expectJSON) {
      await res.body?.cancel();
      requireValue(res.ok);
      return { data: null, headers: res.headers };
    }
    const reader = res.body?.getReader();
    requireValue(reader);
    const events = requestId !== undefined && res.headers.get('content-type')?.startsWith('text/event-stream');
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let buffer = '';
    const maxSize = url === RESOURCE ? 512 * 1024 : 64 * 1024;
    let bytes = 0;
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.length;
      if (bytes > maxSize) {
        await reader.cancel();
        throw new Error();
      }
      buffer += decoder.decode(part.value, { stream: true });
      if (events) {
        // Streamable HTTP may deliver progress events first. Stop on our reply,
        // even if the transport remains open for other notifications.
        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = frames.pop()!;
        for (const frame of frames) {
          const payload = frame.split(/\r?\n/).filter(line => line.startsWith('data:'))
            .map(line => line.slice(5).trimStart()).join('\n');
          if (!payload) continue;
          const data = JSON.parse(payload);
          if (data?.id === requestId) {
            await reader.cancel();
            return { data, headers: res.headers };
          }
        }
      }
    }
    requireValue(!events);
    const data = JSON.parse(buffer + decoder.decode());
    requireValue(data && typeof data === 'object' && !Array.isArray(data));
    return { data, headers: res.headers };
  } catch {
    throw new Error(UNAVAILABLE);
  }
}

async function requestTokens(grant: Record<string, string>): Promise<KalshiTokens> {
  requireEnabled();
  const form = new URLSearchParams({ client_id: CLIENT, resource: RESOURCE, ...grant });
  const startedAt = Date.now();
  const { data } = await post(KALSHI_ISSUER + '/v1/oauth/token', form, { Accept: 'application/json' }, AbortSignal.timeout(8000));
  // OAuth permits omission of scope only when it matches the requested scope.
  requireValue(!data.error && data.token_type?.toLowerCase?.() === 'bearer' &&
    (data.scope === undefined || data.scope === SCOPE) &&
    validSecret(data.access_token) && Number.isSafeInteger(data.expires_in) &&
    data.expires_in > 0 && Number.isSafeInteger(startedAt + data.expires_in * 1000));
  const refreshToken = data.refresh_token ?? grant.refresh_token;
  requireValue(refreshToken === undefined || validSecret(refreshToken));
  return { accessToken: data.access_token, refreshToken, expiresAt: startedAt + data.expires_in * 1000 };
}

export async function exchangeCode(code: string, verifier: string): Promise<KalshiTokens> {
  requireValue(validSecret(code) && /^[A-Za-z0-9._~-]{43,128}$/.test(verifier));
  return requestTokens({
    grant_type: 'authorization_code', code_verifier: verifier, code, redirect_uri: CALLBACK,
  });
}

export async function refreshTokens(tokens: KalshiTokens): Promise<KalshiTokens> {
  requireValue(validSecret(tokens.refreshToken));
  return requestTokens({ grant_type: 'refresh_token', refresh_token: tokens.refreshToken, scope: SCOPE });
}

// Remain able to disconnect after the deployment flag is turned off.
export async function revokeTokens(tokens: KalshiTokens): Promise<void> {
  const revoke = (token: string, hint: string) => post(KALSHI_ISSUER + '/v1/oauth/revoke',
    new URLSearchParams({ client_id: CLIENT, token, token_type_hint: hint }), {}, AbortSignal.timeout(6000), false);
  requireValue(validSecret(tokens.accessToken));
  const results = await Promise.allSettled([
    revoke(tokens.accessToken, 'access_token'),
    ...(validSecret(tokens.refreshToken) ? [revoke(tokens.refreshToken, 'refresh_token')] : []),
  ]);
  requireValue(results.every(item => item.status === 'fulfilled'));
}

function cents(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : null;
}

// Only display unsettled positions, never infer historical P&L or a payable
// commission from a capped, non-archival MCP response.
function snapshot(cash: Record<string, unknown>, holdings: Record<string, unknown>): ClientPortfolio {
  const balanceCents = cents(cash.balance);
  const portfolioValueCents = cents(cash.portfolio_value);
  const rows = holdings.market_positions ?? holdings.positions;
  requireValue(Array.isArray(rows) && (balanceCents !== null || portfolioValueCents !== null));
  const positions: ClientPortfolio['positions'] = [];
  let partial = Boolean(holdings.capped || holdings.truncated || holdings.has_more ||
    holdings.partial || holdings.cursor || holdings.next_cursor || rows.length >= 50 ||
    balanceCents === null || portfolioValueCents === null);
  for (const row of rows.slice(0, 50)) {
    const ticker = row?.ticker ?? row?.market_ticker;
    const amount = row?.position_fp ?? row?.position;
    if (typeof ticker !== 'string' || !/^[A-Z0-9][A-Z0-9._-]{0,127}$/.test(ticker) ||
        !(typeof amount === 'number' || typeof amount === 'string') ||
        !/^-?\d{1,12}(?:\.\d{1,8})?$/.test(String(amount))) {
      partial = true;
      continue;
    }
    const quantity = Number(amount);
    if (quantity !== 0) positions.push({ ticker, side: quantity > 0 ? 'yes' : 'no', quantity: Math.abs(quantity) });
  }
  return { syncedAt: new Date().toISOString(), balanceCents, portfolioValueCents, positions, partial };
}

export async function readPortfolio(tokens: KalshiTokens): Promise<ClientPortfolio> {
  requireEnabled();
  requireValue(validSecret(tokens.accessToken) && Number.isSafeInteger(tokens.expiresAt) && tokens.expiresAt > Date.now());
  const signal = AbortSignal.timeout(10_000);
  const headers: Record<string, string> = {
    Authorization: 'Bearer ' + tokens.accessToken,
    Accept: 'application/json, text/event-stream',
    'Content-Type': 'application/json',
  };
  async function rpc(id: number, method: 'initialize' | 'tools/call', params: object) {
    const { data, headers: responseHeaders } = await post(RESOURCE,
      JSON.stringify({ jsonrpc: '2.0', id, method, params }), headers, signal, true, id);
    requireValue(data.jsonrpc === '2.0' && data.id === id && !data.error && data.result && !data.result.isError);
    if (method === 'initialize') {
      requireValue(data.result.protocolVersion === PROTOCOL && data.result.capabilities?.tools);
      const session = responseHeaders.get('mcp-session-id');
      if (session) {
        requireValue(validSecret(session));
        headers['MCP-Session-Id'] = session;
      }
      headers['MCP-Protocol-Version'] = PROTOCOL;
      return;
    }
    let result = data.result.structuredContent;
    if (!result && data.result.content?.[0]?.type === 'text') {
      try { result = JSON.parse(data.result.content[0].text); } catch { throw new Error(UNAVAILABLE); }
    }
    requireValue(result && typeof result === 'object' && !Array.isArray(result) && !result.error);
    return result;
  }

  await rpc(1, 'initialize', {
    protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 'bridgebox-portfolio', version: '1.0' },
  });
  await post(RESOURCE, JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }),
    headers, signal, false);
  const [cash, holdings] = await Promise.all([
    rpc(2, 'tools/call', { name: 'get_balance', arguments: {} }),
    rpc(3, 'tools/call', { name: 'get_positions', arguments: { settlement_status: 'unsettled', limit: 50 } }),
  ]);
  return snapshot(cash, holdings);
}
