import { test, expect, type Page } from '@playwright/test';
import { openMoreSection, openPrimary, primaryNavigation } from './navigation';

// All account and exchange replies are fixtures. These checks exercise browser
// state and request routing; server-side tenant isolation has separate API tests.
test.use({ serviceWorkers: 'block' });

const users = {
  a: { id: 'fixture-member-a', email: 'member-a@fixture.invalid', role: 'viewer' },
  b: { id: 'fixture-member-b', email: 'member-b@fixture.invalid', role: 'viewer' },
};

async function memberFixture(page: Page, initiallyLinked = true) {
  const state = {
    member: 'a' as keyof typeof users,
    signedIn: true,
    linked: initiallyLinked,
    rejectLink: true,
    rejectSave: false,
    portfolioUnavailable: false,
    ownerRequests: [] as string[],
    linkBodies: [] as Record<string, unknown>[],
    saved: { a: [] as string[], b: [] as string[] },
    saveBodies: [] as Record<string, unknown>[],
  };
  const market = {
    ticker: 'KXHIGHNY-FIXTURE', title: 'Fixture member research market',
    category: 'Climate and Weather', status: 'active',
    yes_bid: '0.40', yes_ask: '0.44', no_ask: '0.60', is_stale: false,
  };
  await page.route('**/api/**', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const resource = url.searchParams.get('resource');
    const view = url.searchParams.get('view');
    if (path === '/api/auth') {
      if (resource === 'watchlist') {
        if (req.method() === 'GET') return route.fulfill({ json: { tickers: state.saved[state.member] } });
        if (req.method() === 'POST' || req.method() === 'DELETE') {
          const body = req.postDataJSON();
          state.saveBodies.push(body);
          if (state.rejectSave) return route.fulfill({ status: 503, json: { error: 'Fixture save unavailable' } });
          state.saved[state.member] = req.method() === 'POST'
            ? [...new Set([...state.saved[state.member], body.ticker])]
            : state.saved[state.member].filter(ticker => ticker !== body.ticker);
          return route.fulfill({ json: { success: true } });
        }
        return route.fulfill({ status: 403, json: { error: 'Fixture blocks unsupported saved changes' } });
      }
      if (resource === 'kalshi') {
        if (req.method() === 'POST') {
          state.linkBodies.push(req.postDataJSON());
          if (state.rejectLink) return route.fulfill({ status: 502, json: { error: 'Fixture exchange rejected this key' } });
          state.linked = true;
          return route.fulfill({ json: { connected: true, status: 'linked', key_id: 'fixture-…' } });
        }
        if (req.method() !== 'GET') return route.fulfill({ status: 403, json: { error: 'Fixture blocks account changes' } });
        if (!state.linked) return route.fulfill({ json: { connected: false, status: 'not_linked' } });
        if (url.searchParams.get('scope') !== 'portfolio')
          return route.fulfill({ json: { connected: true, status: 'linked', key_id: 'fixture-…' } });
        if (state.portfolioUnavailable)
          return route.fulfill({ status: 502, json: { connected: true, status: 'exchange_unavailable', error: 'Fixture portfolio temporarily unavailable' } });
        const memberA = state.member === 'a';
        return route.fulfill({ json: {
          connected: true, status: 'verified_live', account: 'personal',
          available_cash: memberA ? '137.25' : '284.50',
          portfolio_value: '8.75', total_equity: memberA ? '146.00' : '293.25',
          positions: [{ ticker: memberA ? 'MEMBER-A-POSITION' : 'MEMBER-B-POSITION',
            side: 'YES', contracts: '2.00', exposure_dollars: '0.88',
            realized_pnl_dollars: '0.00', fees_paid_dollars: '0.02' }],
          positions_complete: true, checked_at: new Date().toISOString(), read_only: true,
        } });
      }
      if (req.method() === 'POST') {
        const body = req.postDataJSON();
        if (body.action === 'logout') {
          state.signedIn = false;
          return route.fulfill({ json: { success: true } });
        }
        if (body.action === 'login' && body.email === users.b.email) {
          state.member = 'b';
          state.signedIn = true;
          return route.fulfill({ json: { authenticated: true } });
        }
        return route.fulfill({ status: 400, json: { error: 'Unsupported fixture auth action' } });
      }
      return route.fulfill(state.signedIn
        ? { json: { authenticated: true, user: users[state.member] } }
        : { status: 401, json: { error: 'Authentication required' } });
    }
    const ownerPath = ['/api/portfolio', '/api/settings/kalshi', '/api/kill_switch', '/api/orders', '/api/stream'].includes(path);
    if (ownerPath || (path === '/api/markets' && ['weatheredge', 'evidence_review', 'account_audit'].includes(view || ''))) {
      state.ownerRequests.push(req.method() + ' ' + path + url.search);
      return route.fulfill({ status: 403, json: { error: 'Owner account required' } });
    }
    if (req.method() !== 'GET')
      return route.fulfill({ status: 403, json: { error: 'Fixture blocks writes' } });
    const now = new Date().toISOString();
    if (path === '/api/markets' && view === 'station') {
      return route.fulfill({ json: {
        city: { key: url.searchParams.get('city'), station: 'KNYC' },
        observation: { time: now, temperature_f: 50, original_c: 10, quality: 'V' },
        forecast: [{ time: now, temperature_f: 52 }], forecast_updated: now,
        retrieved: now, errors: [], contracts: [],
      } });
    }
    if (path === '/api/markets' && view === 'contract')
      return route.fulfill({ json: { contract: { ...market, rules_primary: 'Fixture settlement rule' }, retrieved: now } });
    const data: Record<string, unknown> = {
      '/api/markets': { markets: [market] },
      '/api/best_trade': { available: false, status: 'NO QUALIFIED TRADE AVAILABLE' },
      '/api/opportunities': { opportunities: [] },
      '/api/agents': { agents: [] },
      '/api/health': { feeds: [] },
      '/api/calibration': null,
    };
    return route.fulfill({ json: data[path] ?? {} });
  });
  await page.route('https://weatheredge.bridgebox.ai/**', route => route.abort());
  return state;
}

async function openPortfolio(page: Page, isMobile: boolean) {
  await openPrimary(page, isMobile, 'My bets');
  await expect(page.getByRole('heading', { name: 'My bets', exact: true })).toBeVisible();
}

test('Fixture My bets shows personal funds and public research without requesting owner services', async ({ page, isMobile }, testInfo) => {
  const state = await memberFixture(page);
  await page.goto('/');
  const overview = page.getByRole('region', { name: 'Find bets', exact: true });
  await expect(overview).toBeVisible();
  await expect(page.locator('header').getByRole('button', { name: /My Kalshi/ })).toBeVisible();
  await primaryNavigation(page, isMobile).getByRole('button', { name: 'More', exact: true }).click();
  const more = page.getByRole('dialog', { name: 'More', exact: true });
  await expect(more).toBeVisible();
  await expect(more.getByRole('button', { name: /Pause order execution|Resume order execution|Review active trading halt|Resume trading/i })).toHaveCount(0);
  await more.getByRole('button', { name: 'Close menu', exact: true }).click();
  await overview.getByRole('button', { name: 'Review bet', exact: true }).click();
  const desk = page.getByRole('region', { name: 'Contract research desk' });
  await expect(desk.getByRole('region', { name: 'Contract review' })).toBeVisible();
  await desk.getByText('Weather data', { exact: true }).click();
  await expect(desk.getByText('Owner subscription required', { exact: true })).toBeVisible();
  await desk.getByText('More research', { exact: true }).click();
  const discussion = desk.getByRole('region', { name: 'Discussion evidence' });
  await discussion.getByLabel(/Paste public comments or research excerpts/).fill('Fixture public source, dated today: one unverified research claim.');
  await discussion.getByRole('button', { name: 'Review distinct excerpts', exact: true }).click();
  await expect(discussion.getByRole('button', { name: 'Review selected public excerpts with AI', exact: true })).toHaveCount(0);
  await expect(discussion.getByRole('heading', { name: 'AI evidence review', exact: true }).locator('..')).toContainText(/owner/i);
  await desk.getByRole('button', { name: 'Close review', exact: true }).click();
  await openMoreSection(page, isMobile, 'Weather research');
  const weather = page.getByRole('region', { name: 'BridgeBox Weather Terminal' });
  await expect(weather.getByText('50.0 °F', { exact: true })).toBeVisible();
  await expect(weather.getByText('Owner subscription required', { exact: true })).toBeVisible();
  await openPortfolio(page, isMobile);
  await expect(page.getByText('MEMBER-A-POSITION', { exact: true })).toBeVisible();
  await expect(page.getByText('$137.25', { exact: true }).first()).toBeVisible();
  const screenshot = testInfo.outputPath('my-bets-fixture.png');
  await page.screenshot({ path: screenshot, fullPage: true, animations: 'disabled' });
  await testInfo.attach('My bets — fixture data', { path: screenshot, contentType: 'image/png' });
  expect(state.ownerRequests).toEqual([]);
  if (isMobile) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  }
});

test('Fixture Saved changes roll back on failure and personal data resets for a different member', async ({ page, isMobile }, testInfo) => {
  const state = await memberFixture(page);
  await page.goto('/');
  const add = page.getByRole('button', { name: 'Add KXHIGHNY-FIXTURE to watchlist', exact: true });
  state.rejectSave = true;
  await add.click();
  await expect(page.getByRole('alert')).toContainText('Could not save watchlist change');
  await expect(add).toHaveAttribute('aria-pressed', 'false');
  expect(state.saved.a).toEqual([]);
  state.rejectSave = false;
  await add.click();
  await expect(page.getByRole('button', { name: 'Remove KXHIGHNY-FIXTURE from watchlist', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => state.saved.a).toEqual(['KXHIGHNY-FIXTURE']);
  expect(state.saveBodies).toEqual([{ ticker: 'KXHIGHNY-FIXTURE' }, { ticker: 'KXHIGHNY-FIXTURE' }]);
  await openPrimary(page, isMobile, 'Saved');
  await expect(page.getByRole('region', { name: 'Saved bets', exact: true })).toBeVisible();
  await expect(page.getByText('Fixture member research market', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Trade\b/ })).toHaveCount(0);
  const screenshot = testInfo.outputPath('saved-fixture.png');
  await page.screenshot({ path: screenshot, fullPage: true, animations: 'disabled' });
  await testInfo.attach('Saved — fixture data', { path: screenshot, contentType: 'image/png' });
  await openPortfolio(page, isMobile);
  await expect(page.getByText('MEMBER-A-POSITION', { exact: true })).toBeVisible();
  await openMoreSection(page, isMobile, 'Sign out');
  await expect(page.getByRole('heading', { name: 'Welcome back', exact: true })).toBeVisible();
  await expect(page.getByText('MEMBER-A-POSITION', { exact: true })).toHaveCount(0);
  await expect(page.locator('header')).toHaveCount(0);
  await page.getByLabel('Email address', { exact: true }).fill(users.b.email);
  await page.getByLabel('Password', { exact: true }).fill('Fixture-password-for-ui-only');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await openPrimary(page, isMobile, 'Saved');
  await expect(page.getByRole('region', { name: 'Saved bets', exact: true })).toBeVisible();
  await expect(page.getByText('Fixture member research market', { exact: true })).toHaveCount(0);
  await openPrimary(page, isMobile, 'Find bets');
  await expect(add).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByRole('button', { name: 'Remove KXHIGHNY-FIXTURE from watchlist', exact: true })).toHaveCount(0);
  await openPortfolio(page, isMobile);
  await expect(page.getByText('MEMBER-B-POSITION', { exact: true })).toBeVisible();
  await expect(page.getByText('MEMBER-A-POSITION', { exact: true })).toHaveCount(0);
  await expect(page.getByText('$137.25', { exact: true })).toHaveCount(0);
  const saved = await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }));
  expect(saved).not.toContain('MEMBER-A-POSITION');
  expect(saved).not.toContain('137.25');
  expect(state.ownerRequests).toEqual([]);
});

test('personal key link requires successful verification and failed refresh removes old balances', async ({ page, isMobile }) => {
  const state = await memberFixture(page, false);
  await page.goto('/');
  await page.locator('header').getByRole('button', { name: /My Kalshi/ }).click();
  const dialog = page.getByRole('dialog', { name: 'My Kalshi account', exact: true });
  await expect(dialog).toBeVisible();
  const fixtureKey = '-----BEGIN PRIVATE KEY-----\nFIXTURE_ONLY_NOT_A_VALID_PRIVATE_KEY\n-----END PRIVATE KEY-----';
  await dialog.getByLabel('Your Kalshi Key ID', { exact: true }).fill('fixture-key-member-a');
  await dialog.getByLabel('Your private key (PEM format)', { exact: true }).fill(fixtureKey);
  await dialog.getByRole('button', { name: 'Verify and Link My Kalshi Account', exact: true }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Fixture exchange rejected this key');
  await expect(dialog.getByText('Connected — read-only', { exact: true })).toHaveCount(0);
  expect(state.linked).toBe(false);
  state.rejectLink = false;
  await dialog.getByRole('button', { name: 'Verify and Link My Kalshi Account', exact: true }).click();
  await expect(dialog.getByText('Connected — read-only', { exact: true })).toBeVisible();
  await expect(dialog.getByLabel('Your private key (PEM format)', { exact: true })).toHaveCount(0);
  expect(state.linkBodies).toHaveLength(2);
  expect(Object.keys(state.linkBodies[1]).sort()).toEqual(['key_id', 'private_key']);
  const saved = await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }));
  expect(saved).not.toContain(fixtureKey);
  expect(saved).not.toContain('fixture-key-member-a');
  await dialog.getByRole('button', { name: 'Close account settings', exact: true }).click();
  await openPortfolio(page, isMobile);
  await expect(page.getByText('MEMBER-A-POSITION', { exact: true })).toBeVisible();
  state.portfolioUnavailable = true;
  await page.getByRole('button', { name: 'Refresh your Kalshi portfolio', exact: true }).click();
  await expect(page.getByText('Your account could not be checked. Refresh to try again.', { exact: true })).toBeVisible();
  await expect(page.getByText('MEMBER-A-POSITION', { exact: true })).toHaveCount(0);
  await expect(page.getByText('$137.25', { exact: true })).toHaveCount(0);
  expect(state.ownerRequests).toEqual([]);
});
