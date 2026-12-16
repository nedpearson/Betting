import { expect, test } from '@playwright/test';
import { openMoreSection, openPrimary } from './navigation';
import { PRIVATE_WATCHLIST_KEY, privateOwnerFixture } from './private-owner-fixture';

test.use({ serviceWorkers: 'block' });

function expectOwnerSession(state: Awaited<ReturnType<typeof privateOwnerFixture>>) {
  expect(state.sessionReads).toBeGreaterThan(0);
  expect(state.memberAccountReads).toBe(0);
  const sessionRequest = state.requests.findIndex(request => request.method === 'GET' && request.path === '/api/auth');
  const portfolioRequest = state.requests.findIndex(request => request.method === 'GET' && request.path === '/api/portfolio');
  expect(sessionRequest).toBeGreaterThanOrEqual(0);
  expect(portfolioRequest).toBeGreaterThan(sessionRequest);
}

test('Fixture authenticated owner My bets and account settings share one verified portfolio without creating orders', async ({ page, isMobile }, testInfo) => {
  const state = await privateOwnerFixture(page);
  await page.goto('/');
  await expect(page.getByRole('region', { name: 'Find bets', exact: true })).toBeVisible();
  await openPrimary(page, isMobile, 'My bets');
  await expect(page.getByRole('heading', { name: 'My bets', exact: true })).toBeVisible();
  await expect(page.getByText('$173.25', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('$182.00', { exact: true })).toBeVisible();
  const holdings = page.getByRole('region', { name: 'Current bets', exact: true });
  const holding = holdings.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Fixture owner holding', exact: true }) });
  await expect(holding).toBeVisible();
  await expect(holding.getByText('Yes holding', { exact: true })).toBeVisible();
  await expect(holding.getByText('$0.88', { exact: true })).toBeVisible();
  await expect(holding.getByText('$2.00', { exact: true })).toBeVisible();
  if (isMobile) {
    const bounds = await holding.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.y).toBeLessThan(700);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  }
  const screenshot = testInfo.outputPath('private-my-bets-fixture.png');
  await page.screenshot({ path: screenshot, fullPage: true, animations: 'disabled' });
  await testInfo.attach('Private My bets — fixture data', { path: screenshot, contentType: 'image/png' });

  const portfolioReads = state.requests.filter(request => request.path === '/api/portfolio').length;
  await openMoreSection(page, isMobile, 'My Kalshi account');
  const settings = page.getByRole('dialog', { name: 'Kalshi account', exact: true });
  await expect(settings).toBeVisible();
  await expect(settings.getByRole('heading', { name: 'Kalshi Account & Gateway', exact: true })).toBeVisible();
  await expect(settings.getByText('VERIFIED', { exact: true })).toBeVisible();
  await expect(settings.getByText('$173.25', { exact: true }).first()).toBeVisible();
  await settings.getByRole('button', { name: 'Close account settings', exact: true }).click();
  await expect(settings).toHaveCount(0);
  expect(state.requests.filter(request => request.path === '/api/portfolio')).toHaveLength(portfolioReads);
  expect(state.requests.filter(request => request.path === '/api/settings/kalshi')).toEqual([]);
  expect(state.requests).toContainEqual({ method: 'GET', path: '/api/portfolio' });
  expectOwnerSession(state);
  expect(state.requests.filter(request => request.method !== 'GET')).toEqual([]);
});

test('Fixture account refresh coalesces overlapping triggers and clears stale cash after failure', async ({ page }) => {
  await page.clock.install();
  const state = await privateOwnerFixture(page);
  const portfolioReads = () => state.requests.filter(request => request.path === '/api/portfolio').length;
  await page.goto('/?tab=portfolio');
  await expect(page.getByRole('button', { name: 'My Kalshi account: $173.25', exact: true })).toBeVisible();
  await expect.poll(portfolioReads).toBe(1);
  await page.getByRole('button', { name: 'My Kalshi account: $173.25', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Kalshi account', exact: true });
  await expect(settings.getByText('VERIFIED', { exact: true })).toBeVisible();
  expect(portfolioReads()).toBe(1);

  state.availableCash = '193.25';
  state.totalEquity = '202.00';
  state.holdPortfolio = true;
  await settings.getByRole('button', { name: 'Refresh account balance', exact: true }).click();
  await expect.poll(portfolioReads).toBe(2);
  await expect(settings.getByText('CHECKING', { exact: true })).toBeVisible();
  await page.evaluate(() => {
    window.dispatchEvent(new Event('online'));
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.clock.fastForward(31_000);
  state.releasePortfolio();
  await expect(settings.getByText('$193.25', { exact: true })).toBeVisible();
  await expect(settings.getByText('$202.00', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'My Kalshi account: $193.25', exact: true })).toBeVisible();
  await expect(settings.getByText('VERIFIED', { exact: true })).toBeVisible();
  expect(portfolioReads()).toBe(2);

  state.portfolioUnavailable = true;
  await settings.getByRole('button', { name: 'Refresh account balance', exact: true }).click();
  await expect(settings.getByText('UNAVAILABLE', { exact: true })).toBeVisible();
  await expect(settings.getByText('Fixture account refresh unavailable', { exact: true })).toBeVisible();
  await expect(settings.getByText('VERIFIED', { exact: true })).toHaveCount(0);
  await expect(page.getByText('$193.25', { exact: true })).toHaveCount(0);
  await expect(page.getByText('$202.00', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'My Kalshi account: Unavailable', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Current bets', exact: true })).toHaveCount(0);
  expect(portfolioReads()).toBe(3);
  expect(state.requests.filter(request => request.path === '/api/settings/kalshi')).toEqual([]);
  expect(state.requests.filter(request => request.method !== 'GET')).toEqual([]);
  expectOwnerSession(state);
});

for (const initiallyHalted of [false, true]) {
  const action = initiallyHalted ? 'Resume order execution' : 'Pause order execution';
  test(`Fixture ${action} keeps the confirmed state and queues a fresh read after an older refresh`, async ({ page, isMobile }) => {
    const state = await privateOwnerFixture(page);
    state.isHalted = initiallyHalted;
    state.allowKillSwitchWrites = true;
    const reads = (path: string) => state.requests.filter(request => request.method === 'GET' && request.path === path).length;
    const haltBanner = page.getByText('EMERGENCY SAFETY HALT ENGAGED:', { exact: true });
    await page.goto('/?tab=portfolio');
    await expect(page.getByRole('button', { name: 'My Kalshi account: $173.25', exact: true })).toBeVisible();
    await expect(haltBanner).toHaveCount(initiallyHalted ? 1 : 0);

    // Hold the whole old snapshot after its kill-switch read has already completed.
    state.availableCash = '183.25';
    state.totalEquity = '192.00';
    state.holdPortfolio = true;
    const oldKillRead = page.waitForResponse(response =>
      response.request().method() === 'GET' && new URL(response.url()).pathname === '/api/kill_switch');
    await page.getByRole('button', { name: 'Refresh all market data and portfolios', exact: true }).click();
    await oldKillRead;
    await expect.poll(() => reads('/api/portfolio')).toBe(2);
    await openMoreSection(page, isMobile, action);
    await expect(haltBanner).toHaveCount(initiallyHalted ? 0 : 1);
    expect(reads('/api/portfolio')).toBe(2);

    state.availableCash = '193.25';
    state.totalEquity = '202.00';
    state.releaseNextPortfolio();
    await expect.poll(() => reads('/api/portfolio')).toBe(3);
    // The new read is still held: the old response must not revert the confirmed state.
    await expect(haltBanner).toHaveCount(initiallyHalted ? 0 : 1);
    await expect(page.getByText('$183.25', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'My Kalshi account: $173.25', exact: true })).toBeVisible();
    state.releasePortfolio();
    await expect(page.getByRole('button', { name: 'My Kalshi account: $193.25', exact: true })).toBeVisible();
    await expect(haltBanner).toHaveCount(initiallyHalted ? 0 : 1);
    expect(reads('/api/portfolio')).toBe(3);
    expect(reads('/api/kill_switch')).toBe(3);
    expect(state.requests.filter(request => request.method !== 'GET')).toEqual([{ method: 'POST', path: '/api/kill_switch' }]);
    expect(state.requests.filter(request => request.path === '/api/orders')).toEqual([]);
    expectOwnerSession(state);
  });
}

test('Fixture temporary key verification never changes or refetches the persistent account', async ({ page }) => {
  const state = await privateOwnerFixture(page);
  state.portfolioUnavailable = true;
  state.allowKeyVerification = true;
  await page.goto('/?tab=portfolio');
  await expect(page.getByText('Fixture account refresh unavailable', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'My Kalshi account: Unavailable', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Kalshi account', exact: true });
  await expect(settings.getByText('UNAVAILABLE', { exact: true })).toBeVisible();
  const portfolioReads = state.requests.filter(request => request.path === '/api/portfolio').length;
  await settings.getByRole('button', { name: 'API Credentials', exact: true }).click();
  await settings.getByLabel('Kalshi API Key ID', { exact: true }).fill('fixture-temporary-key');
  await settings.getByLabel('RSA or Ed25519 Private Key (.pem)', { exact: true }).fill('fixture-only-private-key');
  await settings.getByRole('button', { name: 'Verify Key', exact: true }).click();
  await expect(settings.getByText(/Key verified for this check\. It was not saved\./)).toBeVisible();
  await expect(settings.getByText('UNAVAILABLE', { exact: true })).toBeVisible();
  await expect(settings.getByText('VERIFIED', { exact: true })).toHaveCount(0);
  await expect(settings.getByLabel('RSA or Ed25519 Private Key (.pem)', { exact: true })).toHaveValue('');
  await settings.getByRole('button', { name: 'Live Balance', exact: true }).click();
  await expect(settings.getByText('Fixture account refresh unavailable', { exact: true })).toBeVisible();
  await expect(page.getByText('$999.99', { exact: true })).toHaveCount(0);
  expect(state.requests.filter(request => request.path === '/api/portfolio')).toHaveLength(portfolioReads);
  expect(state.requests.filter(request => request.method === 'GET' && request.path === '/api/settings/kalshi')).toEqual([]);
  expect(state.requests.filter(request => request.method !== 'GET')).toEqual([{ method: 'POST', path: '/api/settings/kalshi' }]);
  expect(state.keyChecks).toEqual([{ key_id: 'fixture-temporary-key', private_key: 'fixture-only-private-key', fee_tier: 'retail' }]);
  expectOwnerSession(state);
});

test('Fixture authenticated owner Saved persists through the personal watchlist API across reloads', async ({ page, isMobile }, testInfo) => {
  const state = await privateOwnerFixture(page, ['FIXTURE-LEGACY-SAVED']);
  // Old browser-wide saved items must not become the authenticated owner's list.
  await page.addInitScript(key => localStorage.setItem(key, JSON.stringify(['FIXTURE-OWNER-HOLDING'])), PRIVATE_WATCHLIST_KEY);
  await page.goto('/');
  await openPrimary(page, isMobile, 'Saved');
  const saved = page.getByRole('region', { name: 'Saved bets', exact: true });
  await expect(saved.getByRole('heading', { name: 'Fixture previously saved bet', exact: true })).toBeVisible();
  await expect(saved.getByRole('heading', { name: 'Fixture owner holding', exact: true })).toHaveCount(0);
  await openPrimary(page, isMobile, 'Find bets');
  await page.getByRole('button', { name: 'Add FIXTURE-OWNER-HOLDING to watchlist', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Remove FIXTURE-OWNER-HOLDING from watchlist', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await openPrimary(page, isMobile, 'Saved');
  await expect(saved.getByRole('heading', { name: 'Fixture owner holding', exact: true })).toBeVisible();
  const readSaved = () => state.saved;
  await expect.poll(readSaved).toEqual(['FIXTURE-LEGACY-SAVED', 'FIXTURE-OWNER-HOLDING']);
  await page.reload();
  await openPrimary(page, isMobile, 'Saved');
  await expect(saved.getByRole('heading', { name: 'Fixture previously saved bet', exact: true })).toBeVisible();
  await expect(saved.getByRole('heading', { name: 'Fixture owner holding', exact: true })).toBeVisible();
  const screenshot = testInfo.outputPath('private-saved-fixture.png');
  await page.screenshot({ path: screenshot, fullPage: true, animations: 'disabled' });
  await testInfo.attach('Private Saved — fixture data', { path: screenshot, contentType: 'image/png' });

  await saved.getByRole('button', { name: 'Remove FIXTURE-OWNER-HOLDING from watchlist', exact: true }).click();
  await expect.poll(readSaved).toEqual(['FIXTURE-LEGACY-SAVED']);
  await page.reload();
  await openPrimary(page, isMobile, 'Saved');
  await expect(saved.getByRole('heading', { name: 'Fixture previously saved bet', exact: true })).toBeVisible();
  await expect(saved.getByRole('heading', { name: 'Fixture owner holding', exact: true })).toHaveCount(0);
  expectOwnerSession(state);
  expect(state.watchlistReads).toBeGreaterThanOrEqual(3);
  expect(state.watchlistChanges).toEqual([
    { method: 'POST', ticker: 'FIXTURE-OWNER-HOLDING' },
    { method: 'DELETE', ticker: 'FIXTURE-OWNER-HOLDING' },
  ]);
  expect(state.requests.filter(request => request.method !== 'GET')).toEqual([
    { method: 'POST', path: '/api/auth' }, { method: 'DELETE', path: '/api/auth' },
  ]);
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key) || 'null'), PRIVATE_WATCHLIST_KEY)).toEqual(['FIXTURE-OWNER-HOLDING']);
});
