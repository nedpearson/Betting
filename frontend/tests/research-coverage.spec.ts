import { test, expect } from '@playwright/test';
import { openMoreSection } from './navigation';
import { isOwnerSession, ownerSession, privateOwnerFixture } from './private-owner-fixture';

test.use({ serviceWorkers: 'block' });

test('owner coverage separates station scope, temperature gaps and on-demand Astra access', async ({ page, isMobile }) => {
  const owner = await privateOwnerFixture(page);
  const now = Date.parse('2026-12-20T20:30:00Z');
  await page.clock.setFixedTime(now);
  await page.route('**/api/health**', route => route.fulfill({ json: { feeds: [{
    name: 'weather_minutetemp', description: 'Private observation', state: 'CONNECTED',
    transport: 'protected_rest', last_source_ts: new Date(now - 59000).toISOString(),
    stale_after_sec: 60, last_error: 'Private message that must stay local',
  }] } }));
  const calls: unknown[] = [];
  await page.route('**/api/markets?view=astra', route => {
    expect(route.request().method()).toBe('POST');
    calls.push(route.request().postDataJSON());
    if (calls.length === 1) return route.fulfill({ status: 502, json: { code: 'model_not_found' } });
    return route.fulfill({ json: {
      model: 'gpt-6.3-astra', prompt: 'research-v2', verified: false, probability_weight: 0,
      review: { summary: 'Sample reviewed.', flag: 'gap', reason: 'missing_core_input',
        challenge: 'The midpoint is insufficient.', checks: ['Check the rules.'], sources: [1], limitations: 'Sample only.' },
    } });
  });
  await page.goto('/');
  await openMoreSection(page, isMobile, 'Data status');
  const coverage = page.getByRole('region', { name: 'Research coverage' });
  await expect(coverage).toContainText('Temperature gaps');
  await expect(coverage).toContainText('estimated edge after fees and slippage');
  await expect(coverage).toContainText('unranked and research only');
  await expect(coverage).not.toContainText('15-minute');
  await expect(coverage).toContainText('quotes and rules only');
  await expect(coverage).toContainText('KNYC, KMDW, KMIA, KLAX');
  await expect(coverage).toContainText('NWS observations only · KDEN, KAUS');
  await expect(coverage).toContainText('KNYC only · CONNECTED');
  await page.clock.setFixedTime(now + 2000);
  await expect(coverage).toContainText('KNYC only · STALE');
  const check = coverage.getByRole('region', { name: 'Astra · Access check' });
  await expect(check.getByRole('status')).toHaveCount(0);
  expect(calls).toHaveLength(0);
  const run = check.getByRole('button', { name: 'Review with Astra' });
  await run.click();
  await expect(check.getByRole('alert')).toContainText('cannot access Astra');
  await expect(check.getByRole('status')).toHaveCount(0);
  await run.click();
  await expect(check.getByRole('status')).toContainText(/Snapshot from.*Sample reviewed/);
  expect(calls).toHaveLength(2);
  for (const payload of calls) expect(payload).toEqual({
    domain: 'market',
    evidence: ['Synthetic daily high temperature market. The only input is a price midpoint. No settlement rule or independent forecast is supplied.'],
  });
  expect(owner.requests.filter(req => req.method !== 'GET')).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
});

test('a client cannot open the owner feed registry through a URL', async ({ page }) => {
  const unexpected: string[] = [];
  await page.route('**/api/**', route => {
    if (isOwnerSession(route)) return route.fulfill({ json: {
      user: { ...ownerSession.user, role: 'client', status: 'pending' },
    } });
    unexpected.push(route.request().url());
    return route.abort();
  });
  await page.goto('/?admin=1&tab=feeds');
  await expect(page.getByRole('heading', { name: 'Awaiting approval' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Research coverage' })).toHaveCount(0);
  expect(unexpected).toEqual([]);
});
