import { isOwnerSession, ownerSession } from './private-owner-fixture';
import { test, expect, type Page } from '@playwright/test';
import { openMoreSection, openPrimary, primaryNavigation } from './navigation';
import { seedPrivateWatchlist } from './private-owner-fixture';

// Fixture-based UI checks exercise research-only behavior without contacting
// financial APIs or depending on live market availability.
test.use({ serviceWorkers: 'block' });

const fixtureMarket = {
  ticker: 'FIXTURE-99DEC14-OUTCOME', title: 'Fixture research contract',
  category: 'General', status: 'active', yes_bid: '0.40', yes_ask: '0.44', no_ask: '0.63',
  close_time: '2099-12-14T18:30:00Z', is_stale: true,
};

async function fixture(page: Page, options: {
  detailUnavailable?: boolean;
  markets?: Record<string, unknown>[];
  opportunities?: Record<string, unknown>[];
} = {}) {
  const writes: string[] = [];
  await seedPrivateWatchlist(page);
  const markets = options.markets || [fixtureMarket];
  await page.route('**/api/**', async route => {
    if (isOwnerSession(route)) return route.fulfill({json:ownerSession});
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() !== 'GET') {
      writes.push(req.method() + ' ' + url.pathname);
      return route.fulfill({ status: 403, json: { error: 'Test blocks writes' } });
    }
    if (url.pathname === '/api/auth') throw Error('Private owner UI must not request member authentication.');
    if (url.pathname === '/api/stream')
      return route.fulfill({ contentType: 'text/event-stream', body: ': fixture\n\n' });
    if (url.pathname === '/api/markets' && url.searchParams.get('view') === 'contract') {
      if (options.detailUnavailable) return route.fulfill({ status: 503, json: { error: 'Fixture unavailable' } });
      const market = markets.find(item => item.ticker === url.searchParams.get('ticker')) || fixtureMarket;
      return route.fulfill({ json: { contract: { ...market, rules_primary: 'Fixture settlement rule' },
        retrieved: new Date().toISOString() } });
    }
    const data: Record<string, unknown> = {
      '/api/markets': { markets },
      '/api/opportunities': { opportunities: options.opportunities || [] },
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

test.describe('Private owner UI and PWA', () => {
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
    await expect(header.getByText('Quote time unverified', { exact: true })).toBeVisible();
  });

  test('Navigation keeps three primary sections and moves research tools into More', async ({ page, isMobile }) => {
    const writes = await fixture(page);
    await page.goto('/');
    const overview = page.getByRole('region', { name: 'Find bets', exact: true });
    await expect(overview).toBeVisible();
    await expect(overview.getByRole('heading', { name: 'Find your next bet', exact: true })).toBeVisible();
    const nav = primaryNavigation(page, isMobile);
    await expect(nav.getByRole('button')).toHaveCount(4);
    for (const name of ['Find bets', 'My bets', 'Saved', 'More'])
      await expect(nav.getByRole('button', { name, exact: true })).toBeVisible();
    await openPrimary(page, isMobile, 'Saved');
    await expect(page.getByRole('region', { name: 'Saved bets', exact: true })).toBeVisible();
    await nav.getByRole('button', { name: 'More', exact: true }).click();
    const more = page.getByRole('dialog', { name: 'More', exact: true });
    await expect(more).toBeVisible();
    for (const label of ['Browse all markets', 'Weather research', 'Data status', 'Research agents', 'Model accuracy'])
      await expect(more.getByRole('button', { name: new RegExp(`^${label}(?:\\s|$)`) })).toBeVisible();
    await expect(more.getByRole('button', { name: 'Close menu', exact: true })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(more).toHaveCount(0);
    await expect(nav.getByRole('button', { name: 'More', exact: true })).toBeFocused();
    await openMoreSection(page, isMobile, 'Data status');
    await expect(page.getByRole('region', { name: 'External feed registry' })).toBeVisible();
    await openMoreSection(page, isMobile, 'Browse all markets');
    await expect(page.getByRole('region', { name: 'BridgeBox Discover' })).toBeVisible();
    await openPrimary(page, isMobile, 'Find bets');
    await expect(overview).toBeVisible();
    expect(writes).toEqual([]);
  });

  test('Fixture Find bets shows reported asks and close time, then opens evidence without placing orders', async ({ page }) => {
    const details = { detailUnavailable: false };
    const writes = await fixture(page, details);
    await page.goto('/');
    const overview = page.getByRole('region', { name: 'Find bets', exact: true });
    await expect(overview.getByText(/Quotes are prices, not AI forecasts/)).toBeVisible();
    const card = overview.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Fixture research contract' }) });
    await expect(card.getByText('Stale snapshot · check latest price', { exact: true })).toBeVisible();
    const prices = card.locator('[aria-label="Quoted cost per contract"]');
    await expect(prices.getByText('YES', { exact: true }).locator('..')).toContainText('44¢');
    await expect(prices.getByText('NO', { exact: true }).locator('..')).toContainText('63¢');
    await expect(card.getByText('42.0%', { exact: true })).toHaveCount(0);
    await expect(card.getByText('56¢', { exact: true })).toHaveCount(0);
    await expect(card.getByText(/Model estimate/)).toHaveCount(0);
    await expect(card.getByText(/^Closes Dec 14, /)).toBeVisible();
    const kalshi = card.getByRole('link', { name: 'Open in Kalshi', exact: true });
    const exactContractUrl = 'https://kalshi.com/markets/fixture/fixture-99dec14?op_market_ticker=FIXTURE-99DEC14-OUTCOME';
    await expect(kalshi).toHaveAttribute('href', exactContractUrl);
    await expect(kalshi).toHaveAttribute('target', '_blank');
    await expect(kalshi).toHaveAttribute('rel', /noopener/);
    await expect(overview.getByText(/Links open the exact contract on Kalshi/)).toBeVisible();
    await card.getByRole('button', { name: 'Review bet', exact: true }).click();
    const desk = overview.getByRole('region', { name: 'Contract research desk' });
    await expect(desk.getByRole('region', { name: 'Contract review' })).toBeVisible();
    await expect(desk.getByRole('link', { name: 'Continue on Kalshi', exact: true })).toHaveAttribute('href', exactContractUrl);
    await expect(desk.getByText(/No order is created here/)).toBeVisible();
    await expect(desk.getByText('Exchange midpoint, not AI forecast', { exact: false })).not.toBeVisible();
    await desk.getByText('Price details', { exact: true }).click();
    await expect(desk.getByText('Exchange midpoint, not AI forecast', { exact: false })).toBeVisible();
    await expect(desk.getByText('42.0%', { exact: true })).toBeVisible();
    await desk.getByText('Exact exchange settlement rules', { exact: true }).click();
    await expect(desk.getByText('Fixture settlement rule', { exact: true })).toBeVisible();
    details.detailUnavailable = true;
    await page.getByRole('button', { name: 'Refresh all market data and portfolios', exact: true }).click();
    await expect(desk.getByRole('alert')).toContainText('Contract details unavailable. No prices or rules substituted.');
    await expect(desk.getByRole('region', { name: 'Contract review' })).toHaveCount(0);
    await expect(desk.getByText('Fixture settlement rule', { exact: true })).toHaveCount(0);
    await expect(desk.getByRole('link', { name: 'Continue on Kalshi', exact: true })).toHaveCount(0);
    await desk.getByRole('button', { name: 'Close review' }).click();
    await expect(desk).toHaveCount(0);
    expect(writes).toEqual([]);
  });

  test('Unavailable contract evidence fails closed without preview or order controls', async ({ page }) => {
    const writes = await fixture(page, { detailUnavailable: true });
    await page.goto('/');
    const overview = page.getByRole('region', { name: 'Find bets', exact: true });
    await expect(overview.getByText(/Links open the exact contract on Kalshi/)).toBeVisible();
    await overview.getByRole('button', { name: 'Review bet', exact: true }).click();
    const desk = overview.getByRole('region', { name: 'Contract research desk' });
    await expect(desk.getByRole('alert')).toContainText('Contract details unavailable. No prices or rules substituted.');
    await expect(desk.getByRole('region', { name: 'Contract review' })).toHaveCount(0);
    await expect(desk.getByRole('button', { name: /Preview|Place order|Buy now/i })).toHaveCount(0);
    await expect(desk.getByRole('link', { name: 'Continue on Kalshi', exact: true })).toHaveCount(0);
    expect(writes).toEqual([]);
  });

  test('Fixture Find bets rejects unsupported model labels and withholds missing quotes or close times', async ({ page }, testInfo) => {
    const markets = [
      { ...fixtureMarket, ticker: 'FIXTURE-ELIGIBLE', title: 'Fixture eligible contract', is_stale: false, fetched_at: new Date().toISOString(), yes_bid: '0.37' },
      { ...fixtureMarket, ticker: 'FIXTURE-STALE', title: 'Fixture stale contract' },
      { ...fixtureMarket, ticker: 'KXHIGHNY-WEATHER', title: 'Fixture weather contract', category: 'Climate and Weather', is_stale: false },
      { ...fixtureMarket, ticker: 'FIXTURE-MISSING', title: 'Fixture missing data contract', yes_ask: null, no_ask: null, close_time: null, is_stale: false },
      { ...fixtureMarket, ticker: 'FIXTURE-NOASK', title: 'Fixture missing NO ask contract', no_ask: null, is_stale: false },
      { ...fixtureMarket, ticker: 'FIXTURE-INCOMPLETE', title: 'Fixture incomplete model contract', is_stale: false },
    ];
    const opportunities = markets.map(market => ({
      validation: { status: 'validated' }, // Synthetic presentation fixtures only.
      ticker: market.ticker, action: 'BUY_NO', category: 'CANDIDATE',
      entry_price: '0.63', max_entry_price: '0.65', estimated_probability: market.ticker === 'FIXTURE-INCOMPLETE' ? '1.20' : '0.80', conservative_probability: '0.70',
      market_probability: '0.42', conservative_edge: '0.07', net_roi: '0.11', recommended_contracts: '1',
      recommended_stake: '0.63', max_loss: '0.63', max_profit: '0.37',
      model: market.ticker === 'FIXTURE-INCOMPLETE' ? '' : 'Fixture independent model', evidence_summary: 'Fixture evidence for presentation tests only.',
    }));
    const writes = await fixture(page, { markets, opportunities });
    await page.goto('/');
    const overview = page.getByRole('region', { name: 'Find bets', exact: true });
    const eligible = overview.getByRole('article', { name: 'Fixture eligible contract', exact: true });
    await expect(eligible).toBeVisible();
    await expect(eligible).not.toContainText(/Model estimate|80% win chance|VALIDATED OPPORTUNITY/);
    await expect(eligible.getByLabel('NO quote, model pick')).toHaveCount(0);
    await expect(overview.getByText('NO QUALIFIED OPPORTUNITY', { exact: true })).toBeVisible();
    for (const title of ['Fixture stale contract', 'Fixture weather contract', 'Fixture missing data contract', 'Fixture missing NO ask contract', 'Fixture incomplete model contract'])
      await expect(overview.getByRole('article', { name: title, exact: true }).getByText(/Model estimate/)).toHaveCount(0);
    const missing = overview.getByRole('article', { name: 'Fixture missing data contract', exact: true });
    await expect(missing.getByText('No quote', { exact: true })).toHaveCount(2);
    await expect(missing.getByText('Closes Time unavailable', { exact: true })).toBeVisible();
    await expect(missing.getByText(/Quote time unverified/)).toBeVisible();
    await expect(missing.getByText(/40¢|60¢|42\.0%/)).toHaveCount(0);
    const noAsk = overview.getByRole('article', { name: 'Fixture missing NO ask contract', exact: true });
    await expect(noAsk.getByText('No quote', { exact: true })).toHaveCount(1);
    await expect(noAsk.getByText(/^Closes Dec 14, /)).toBeVisible();
    const screenshot = testInfo.outputPath('find-bets-fixture.png');
    await page.screenshot({ path: screenshot, fullPage: true, animations: 'disabled' });
    await testInfo.attach('Find bets — fixture data', { path: screenshot, contentType: 'image/png' });
    expect(writes).toEqual([]);
  });
});