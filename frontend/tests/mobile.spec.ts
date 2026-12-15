import { test, expect, type Page } from '@playwright/test';

// Fixture-based UI checks exercise research-only behavior without contacting
// financial APIs or depending on live market availability.
test.use({ serviceWorkers: 'block' });

async function fixture(page: Page, detailUnavailable = false) {
  const writes: string[] = [];
  const market = { ticker: 'FIXTURE-RESEARCH', title: 'Fixture research contract',
    category: 'General', status: 'active', yes_bid: '0.40', yes_ask: '0.44', is_stale: true };
  await page.route('**/api/**', async route => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() !== 'GET') {
      writes.push(req.method() + ' ' + url.pathname);
      return route.fulfill({ status: 403, json: { error: 'Test blocks writes' } });
    }
    if (url.pathname === '/api/auth') {
      const resource = url.searchParams.get('resource');
      if (resource === 'watchlist') return route.fulfill({ json: { tickers: [] } });
      if (resource === 'kalshi') return route.fulfill({ json: { connected: false, status: 'not_linked' } });
      return route.fulfill({ json: { authenticated: true, user: {
        id: 'fixture-owner', email: 'owner@fixture.invalid', role: 'owner',
      } } });
    }
    if (url.pathname === '/api/stream')
      return route.fulfill({ contentType: 'text/event-stream', body: ': fixture\n\n' });
    if (url.pathname === '/api/markets' && url.searchParams.get('view') === 'contract') {
      if (detailUnavailable) return route.fulfill({ status: 503, json: { error: 'Fixture unavailable' } });
      return route.fulfill({ json: { contract: { ...market, rules_primary: 'Fixture settlement rule' },
        retrieved: new Date().toISOString() } });
    }
    const data: Record<string, unknown> = {
      '/api/markets': { markets: [market] },
      '/api/opportunities': { opportunities: [] },
      '/api/best_trade': { available: false, status: 'NO QUALIFIED TRADE AVAILABLE' },
      '/api/agents': { agents: [] },
      '/api/portfolio': null,
      '/api/health': { feeds: [] },
      '/api/calibration': null,
      '/api/kill_switch': { is_halted: true },
      '/api/settings/kalshi': { connected: false }
    };
    return route.fulfill({ json: data[url.pathname] ?? {} });
  });
  return writes;
}

test.describe('Mobile-First & PWA Verification Suite', () => {
  test('PWA manifest exists and is valid', async ({ request, baseURL }) => {
    const res = await request.get(`${baseURL}/manifest.webmanifest`);
    expect(res.status()).toBe(200);
    const manifest = await res.json();
    expect(manifest.name).toBe('Betting Intelligence OS');
    expect(manifest.short_name).toBe('Betting OS');
    expect(manifest.display).toBe('standalone');
    expect(manifest.start_url).toBe('/');
    expect(manifest.icons.length).toBeGreaterThanOrEqual(2);
  });

  test('Service worker sw.js is accessible', async ({ request, baseURL }) => {
    const res = await request.get(`${baseURL}/sw.js`);
    expect(res.status()).toBe(200);
    const body = await res.text();
    expect(res.headers()['content-type']).toMatch(/javascript|ecmascript/i);
    expect(body).toContain('no-store');
    expect(body).toContain('clients.claim');
    expect(body).toContain('caches.delete');
    expect(body).not.toContain('caches.put');
    expect(body).toContain('skipWaiting');
  });

  test('Truthful data freshness badge and branding render correctly', async ({ page }) => {
    await fixture(page);
    await page.goto('/');
    await expect(page).toHaveTitle(/Betting Intelligence OS/);

    // Header brand and truthful freshness indicator
    const header = page.locator('header');
    await expect(header).toBeVisible();

    // Missing source time must remain explicitly unverified.
    await expect(header.getByText('UNVERIFIED', { exact: true })).toBeVisible();
  });

  test('Navigation opens current sections and mobile More menu', async ({ page, isMobile }) => {
    const writes = await fixture(page);
    await page.goto('/');
    const overview = page.getByRole('region', { name: 'Market overview' });
    await expect(overview).toBeVisible();
    if (isMobile) {
      const nav = page.getByRole('navigation');
      await expect(nav.getByRole('button')).toHaveCount(5);
      for (const name of [/^Markets$/, /^Discover$/, /Watchlist$/, /Portfolio$/, /^More$/])
        await expect(nav.getByRole('button', { name })).toBeVisible();
      await nav.getByRole('button', { name: /Watchlist$/ }).click();
      await expect(page.getByRole('heading', { name: 'Personal Market Watchlist' })).toBeVisible();
      await nav.getByRole('button', { name: 'More', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'All Analytical Features' })).toBeVisible();
      for (const label of ['AI Agents Command Center', 'Model Accuracy & Brier Score', 'Data Feeds & Connectivity'])
        await expect(page.getByRole('button', { name: new RegExp(label) })).toBeVisible();
      await page.getByRole('button', { name: /Data Feeds & Connectivity/ }).click();
      await expect(page.getByRole('heading', { name: 'All Analytical Features' })).toHaveCount(0);
      await nav.getByRole('button', { name: 'Discover', exact: true }).click();
      await expect(page.getByRole('region', { name: 'BridgeBox Discover' })).toBeVisible();
      await nav.getByRole('button', { name: 'Markets', exact: true }).click();
    } else {
      await page.getByRole('button', { name: /^Discover/ }).click();
      await expect(page.getByRole('region', { name: 'BridgeBox Discover' })).toBeVisible();
      await page.getByRole('button', { name: 'Markets', exact: true }).click();
    }
    await expect(overview).toBeVisible();
    expect(writes).toEqual([]);
  });

  test('Research card opens fixture contract evidence without trade recommendations', async ({ page }) => {
    const writes = await fixture(page);
    await page.goto('/');
    const overview = page.getByRole('region', { name: 'Market overview' });
    await expect(overview.getByText(/No independently certified forecast/)).toBeVisible();
    const card = overview.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Fixture research contract' }) });
    await expect(card.getByText('STALE SNAPSHOT', { exact: true })).toBeVisible();
    await expect(card.getByText('Exchange midpoint, not AI forecast')).toBeVisible();
    await card.getByRole('button', { name: 'Review contract & evidence' }).click();
    const desk = overview.getByRole('region', { name: 'Contract research desk' });
    await expect(desk.getByRole('region', { name: 'Contract review' })).toBeVisible();
    await expect(desk.getByText(/Live order submission is disabled/)).toBeVisible();
    await desk.getByText('Exact exchange settlement rules', { exact: true }).click();
    await expect(desk.getByText('Fixture settlement rule', { exact: true })).toBeVisible();
    await desk.getByRole('button', { name: 'Close review' }).click();
    await expect(desk).toHaveCount(0);
    expect(writes).toEqual([]);
  });

  test('Unavailable contract evidence fails closed without preview or order controls', async ({ page }) => {
    const writes = await fixture(page, true);
    await page.goto('/');
    const overview = page.getByRole('region', { name: 'Market overview' });
    await expect(overview.getByText(/Live purchases are unavailable/)).toBeVisible();
    await overview.getByRole('button', { name: 'Review contract & evidence' }).click();
    const desk = overview.getByRole('region', { name: 'Contract research desk' });
    await expect(desk.getByRole('alert')).toContainText('Contract details unavailable. No prices or rules substituted.');
    await expect(desk.getByRole('region', { name: 'Contract review' })).toHaveCount(0);
    await expect(desk.getByRole('button', { name: /Preview|Place order|Buy now/i })).toHaveCount(0);
    expect(writes).toEqual([]);
  });
});
