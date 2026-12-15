import { expect, test } from '@playwright/test';
import { openMoreSection, openPrimary } from './navigation';
import { PRIVATE_WATCHLIST_KEY, privateOwnerFixture } from './private-owner-fixture';

test.use({ serviceWorkers: 'block' });

test('Fixture private My bets uses existing owner portfolio and settings routes without creating orders', async ({ page, isMobile }, testInfo) => {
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

  const settingsReads = state.requests.filter(request => request.path === '/api/settings/kalshi').length;
  await openMoreSection(page, isMobile, 'My Kalshi account');
  const settings = page.getByRole('dialog', { name: 'Kalshi account', exact: true });
  await expect(settings).toBeVisible();
  await expect(settings.getByRole('heading', { name: 'Kalshi Account & Gateway', exact: true })).toBeVisible();
  await expect(settings.getByText('CONFIGURED', { exact: true })).toBeVisible();
  await expect(settings.getByText('$173.25', { exact: true }).first()).toBeVisible();
  await expect.poll(() => state.requests.filter(request => request.path === '/api/settings/kalshi').length).toBeGreaterThan(settingsReads);
  await settings.getByRole('button', { name: 'Close account settings', exact: true }).click();
  await expect(settings).toHaveCount(0);
  expect(state.requests).toContainEqual({ method: 'GET', path: '/api/portfolio' });
  expect(state.requests.filter(request => request.path === '/api/auth')).toEqual([]);
  expect(state.requests.filter(request => request.method !== 'GET')).toEqual([]);
});

test('Fixture private Saved preserves existing items and original local persistence across reloads', async ({ page, isMobile }, testInfo) => {
  const state = await privateOwnerFixture(page, ['FIXTURE-LEGACY-SAVED']);
  await page.goto('/');
  await openPrimary(page, isMobile, 'Saved');
  const saved = page.getByRole('region', { name: 'Saved bets', exact: true });
  await expect(saved.getByRole('heading', { name: 'Fixture previously saved bet', exact: true })).toBeVisible();
  await openPrimary(page, isMobile, 'Find bets');
  await page.getByRole('button', { name: 'Add FIXTURE-OWNER-HOLDING to watchlist', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Remove FIXTURE-OWNER-HOLDING from watchlist', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await openPrimary(page, isMobile, 'Saved');
  await expect(saved.getByRole('heading', { name: 'Fixture owner holding', exact: true })).toBeVisible();
  const readSaved = () => page.evaluate(key => JSON.parse(localStorage.getItem(key) || 'null'), PRIVATE_WATCHLIST_KEY);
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
  expect(state.requests.filter(request => request.path === '/api/auth')).toEqual([]);
  expect(state.requests.filter(request => request.method !== 'GET')).toEqual([]);
});
