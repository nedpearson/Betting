import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (relative) => readFileSync(new URL('../' + relative, import.meta.url), 'utf8');

const ownerEndpoints = [
  'api/orders.ts',
  'api/portfolio.ts',
  'api/settings/kalshi.ts',
  'api/kill_switch.ts',
];

const authenticatedEndpoints = [
  'api/agents.ts',
  'api/best_trade.ts',
  'api/calibration.ts',
  'api/health.ts',
  'api/markets.ts',
  'api/opportunities.ts',
  'api/stream.ts',
];

test('all private exchange endpoints require verified owner role', () => {
  for (const path of ownerEndpoints) {
    const source = read(path);
    assert.match(source, /await requireOwner\(req, res\)/, path);
    assert.ok(source.indexOf('await requireOwner(req, res)') < source.indexOf('getKalshiCredentials(') || !source.includes('getKalshiCredentials('), path);
  }
});

test('all public research APIs require an authenticated session', () => {
  for (const path of authenticatedEndpoints) {
    assert.match(read(path), /await requireAuth\(req, res\)/, path);
  }
});

test('live orders require explicit environment gates', () => {
  const source = read('api/orders.ts');
  assert.match(source, /BOI_MODE/);
  assert.match(source, /BOI_LIVE_EXECUTION_CONFIRMED/);
  assert.doesNotMatch(source, /intra_exchange_instance_transfer/);
});

test('browser app is gated before mounting any private data components', () => {
  assert.match(read('src/main.tsx'), /<AuthGate><App \/><\/AuthGate>/);
  assert.match(read('src/components/MobileMoreModal.tsx'), /onClick=\{\(\) => void logout\(\)\}[\s\S]*Sign out/);
});

test('watchlists are server-persisted and require an authenticated owner row', () => {
  const source = read('src/hooks/useWatchlist.ts');
  const backend = read('api/_watchlist.ts');
  assert.match(source, /\/api\/auth\?resource=watchlist/);
  assert.match(source, /user\?\.id/);
  assert.match(backend, /user_id: user\.id/);
  assert.match(backend, /await requireAuth\(req, res\)/);
  assert.match(read('api/auth.ts'), /handleWatchlist\(req, res\)/);
  assert.doesNotMatch(source, /KXHIGHDEN-26OCT23/);
});

test('session tokens stay in server-issued HttpOnly cookies', () => {
  const source = read('api/_auth.ts');
  assert.match(source, /HttpOnly/);
  assert.match(source, /SameSite=Lax/);
  assert.match(source, /requireOwner/);
  assert.match(source, /requestOriginAllowed/);
  assert.match(source, /BOI_OWNER_USER_ID/);
});
