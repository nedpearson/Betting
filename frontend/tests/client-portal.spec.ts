import { expect, test, type Page } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

const ticker = 'KXHIGHNY-26DEC16-B57.5';
const client = {
  id: '00000000-0000-4000-8000-000000000001', username: 'river', email: 'river@example.test',
  role: 'client', status: 'active', rateBps: 1250, feeVersion: 3, acceptedVersion: 3,
  syncEnabled: false, marketEnabled: false,
};

// Only load the local build. Fail on unsolicited API calls, including owner data
// and order endpoints, even if the UI hides their responses.
async function portal(page: Page, baseURL: string, overrides: Partial<typeof client> = {}, connected = false) {
  const user = { ...client, ...overrides };
  const requests: string[] = [];
  const writes: { op: string; body: unknown }[] = [];
  const blocked: string[] = [];
  const tickers = new Set<string>();
  await page.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    const op = url.searchParams.get('op') || '';
    const method = req.method();
    const reject = () => {
      blocked.push(method + ' ' + url.pathname + ' ' + op);
      return route.abort();
    };
    if (url.origin !== new URL(baseURL).origin) return reject();
    if (!url.pathname.startsWith('/api/')) return method === 'GET' ? route.continue() : reject();
    if (url.pathname !== '/api/members') return reject();
    if (op !== 'session' && req.headers()['x-boi-member'] !== user.id) return reject();
    requests.push(op);
    if (method === 'GET') {
      if (op === 'session') return route.fulfill({ json: { user } });
      if (op === 'markets' && user.marketEnabled) return route.fulfill({ json: {
        markets: [{
          ticker: 'DEMO-BTC-B1', title: 'Example licensed contract', category: 'Crypto', status: 'active',
          close_time: '2099-12-14T18:30:00Z', is_stale: false, yes_bid: '0.40', yes_ask: '0.44', no_ask: '0.60',
        }], opportunities: [],
      } });
      if (op === 'watchlist') return route.fulfill({ json: { tickers: [...tickers] } });
      if (op === 'ledger') return route.fulfill({ json: {
        netCents: 7609, peakCents: 9800, commissionCents: 1225, entries: [
          { reference: 'WIN-1', settledAt: '2026-12-18T02:00:00Z', netCents: 9800, rateBps: 1250, commissionCents: 1225 },
          { reference: 'LOSS-2', settledAt: '2026-12-18T03:00:00Z', netCents: -2191, rateBps: 1250, commissionCents: 0 },
        ],
      } });
      if (op === 'portfolio' && user.syncEnabled) return route.fulfill({ json: connected ? {
        connected, portfolio: {
          syncedAt: new Date().toISOString(), balanceCents: 4567, portfolioValueCents: null,
          positions: [{ ticker, side: 'no', quantity: 2 }], partial: true,
        },
      } : { connected } });
    }
    if (method === 'POST') {
      const body = req.postDataJSON();
      writes.push({ op, body });
      if (op === 'accept' && body.version === user.feeVersion) user.acceptedVersion = body.version;
      else if (op === 'connect' && user.syncEnabled) {
        return route.fulfill({ json: { url: 'https://kalshi.com.invalid/oauth/authorize' } });
      }
      else if (op === 'disconnect') connected = false;
      else if (op === 'watchlist') {
        if (body.save) tickers.add(body.ticker);
        else tickers.delete(body.ticker);
        return route.fulfill({ json: { tickers: [...tickers] } });
      } else return reject();
      return route.fulfill({ json: { success: true } });
    }
    return reject();
  });
  await page.goto('/');
  return { requests, writes, blocked };
}

for (const [status, heading] of [['pending', 'Awaiting approval'], ['suspended', 'Account suspended']]) {
  test(status + ' clients cannot load account data', async ({ page, baseURL }) => {
    const state = await portal(page, baseURL!, { status, syncEnabled: true, marketEnabled: true });
    await expect(page.getByRole('heading', { name: heading })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
    await expect(page.getByLabel('Kalshi ticker')).toHaveCount(0);
    expect(state.requests.filter(op => op !== 'session')).toEqual([]);
    expect(state.blocked).toEqual([]);
  });
}

test('a rate change requires explicit consent before loading shortcuts or statements', async ({ page, baseURL }) => {
  const state = await portal(page, baseURL!, { acceptedVersion: 2 });
  await expect(page.getByRole('heading', { name: 'Review commission terms' })).toBeVisible();
  await expect(page.locator('body')).toContainText('12.5%');
  const accept = page.getByRole('button', { name: 'Accept terms' });
  await expect(accept).toBeDisabled();
  await page.getByRole('checkbox', { name: /I agree to these commission terms/ }).check();
  expect(state.requests.filter(op => op !== 'session')).toEqual([]);
  await accept.click();
  await expect(page.getByRole('heading', { name: 'Commission statement' })).toBeVisible();
  await expect(page.locator('body')).toContainText('$76.09');
  await expect(page.locator('body')).toContainText('$12.25');
  await expect(page.locator('body')).toContainText('LOSS-2');
  expect(state.writes).toEqual([{ op: 'accept', body: { version: 3 } }]);
  expect(state.blocked).toEqual([]);
});

test('shortcuts sync by ticker without linking a portfolio or opening a trade', async ({ page, baseURL }) => {
  const state = await portal(page, baseURL!);
  await expect(page.getByRole('link', { name: 'Open portfolio' })).toHaveAttribute('href', 'https://kalshi.com/portfolio');
  await expect(page.getByRole('link', { name: 'Kalshi profile' })).toHaveAttribute('href', 'https://kalshi.com/account/profile');
  await expect(page.locator('body')).toContainText('Portfolio sync isn’t enabled');
  await page.getByLabel('Kalshi ticker').fill('https://example.test/kalshi');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('ticker');
  expect(state.writes).toEqual([]);
  await page.getByLabel('Kalshi ticker').fill(ticker.toLowerCase());
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const saved = page.getByRole('link', { name: ticker });
  await expect(saved).toHaveAttribute('href', 'https://kalshi.com/markets/kxhighny/kxhighny-26dec16?op_market_ticker=' + ticker);
  await expect(saved).toHaveAttribute('rel', /noreferrer/);
  await page.reload();
  await expect(saved).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: 'Remove ' + ticker }).click();
  await expect(saved).toHaveCount(0);
  expect(state.writes).toEqual([true, false].map(save => ({ op: 'watchlist', body: { ticker, save } })));
  expect(state.requests).not.toContain('portfolio');
  expect(state.blocked).toEqual([]);
});

test('linked clients see their own snapshot and can revoke access', async ({ page, baseURL }) => {
  const state = await portal(page, baseURL!, { syncEnabled: true }, true);
  await expect(page.locator('body')).toContainText('$45.67');
  await expect(page.locator('body')).toContainText(ticker);
  await expect(page.locator('body')).toContainText('Some data is missing');
  await expect(page.locator('body')).toContainText('Unavailable');
  await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
  expect(state.writes).toEqual([]);
  await page.getByRole('button', { name: 'Confirm disconnect' }).click();
  await expect(page.locator('body')).not.toContainText('$45.67');
  expect(state.writes).toEqual([{ op: 'disconnect', body: {} }]);
  expect(state.blocked).toEqual([]);
});

test('an unconfirmed revocation clears balances and points to Kalshi settings', async ({page, baseURL}) => {
  const state = await portal(page, baseURL!, { syncEnabled: true }, true);
  await page.route('**/api/members?op=disconnect*', route => route.fulfill({ json: { success: true, revoked: false } }));
  await expect(page.locator('body')).toContainText('$45.67');
  await page.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm disconnect' }).click();
  await expect(page.getByRole('alert')).toContainText('could not confirm revocation');
  await expect(page.getByRole('link', { name: 'Kalshi settings' })).toHaveAttribute('href', 'https://kalshi.com/account/settings');
  await expect(page.locator('body')).not.toContainText('$45.67');
  expect(state.blocked).toEqual([]);
});

test('suspension still allows unlinking without retrieving a private portfolio', async ({page, baseURL}) => {
  const state = await portal(page, baseURL!, { status: 'suspended', syncEnabled: false }, true);
  await page.getByRole('button', { name: 'Disconnect a previous Kalshi link' }).click();
  await page.getByRole('button', { name: 'Confirm disconnect' }).click();
  await expect(page.getByRole('status')).toContainText('Disconnected from this app');
  expect(state.requests.filter(op => op !== 'session')).toEqual(['disconnect']);
  expect(state.blocked).toEqual([]);
});

test('a lookalike OAuth destination is rejected before navigation', async ({ page, baseURL }) => {
  const state = await portal(page, baseURL!, { syncEnabled: true });
  await page.getByRole('button', { name: 'Connect Kalshi' }).click();
  await expect(page.getByRole('alert')).toContainText('Kalshi sign-in is unavailable.');
  expect(new URL(page.url()).origin).toBe(new URL(baseURL!).origin);
  expect(state.writes).toEqual([{ op: 'connect', body: {} }]);
  expect(state.blocked).toEqual([]);
});

test('licensed research opens only on request and stays separate from owner data', async ({ page, baseURL }) => {
  const state = await portal(page, baseURL!, { marketEnabled: true });
  const browse = page.getByRole('button', { name: 'Market research' });
  await expect(browse).toBeVisible();
  expect(state.requests).not.toContain('markets');
  await browse.click();
  await expect(page.getByText('Example licensed contract')).toBeVisible();
  await page.getByRole('button', { name: 'My account' }).click();
  await expect(page.getByRole('heading', { name: 'My shortcuts' })).toBeVisible();
  expect(state.requests).toContain('markets');
  expect(state.blocked).toEqual([]);
});
