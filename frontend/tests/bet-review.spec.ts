import { isOwnerSession, ownerSession } from './private-owner-fixture';
import { test, expect, type Page } from '@playwright/test';
import { seedPrivateWatchlist } from './private-owner-fixture';

// Bet review must never look like a recommendation, must explain unavailable
// sides, and must come into view on every Review bet tap. No orders are possible.
test.use({ serviceWorkers: 'block' });

const markets = Array.from({ length: 6 }, (_, i) => ({
  ticker: `KXHIGHMIA-FIXTURE-${i}`, title: `Fixture Miami high ${70 + i}`, category: 'Climate and Weather', status: 'active',
  yes_bid: '0.00', yes_ask: '0.01', no_bid: '0.99', no_ask: '1.00', close_time: '2099-12-14T18:30:00Z', is_stale: false,
}));

async function setup(page: Page) {
  const writes: string[] = [];
  await seedPrivateWatchlist(page);
  await page.route('**/api/**', async route => {
    if (isOwnerSession(route)) return route.fulfill({json:ownerSession});
    const req = route.request();
    const url = new URL(req.url());
    // The weather panel's ticket lookup is a POST that reads data; it is allowed, as in weatheredge.spec.ts.
    const ticketLookup = url.pathname === '/api/markets' && url.searchParams.get('view') === 'weatheredge' && url.searchParams.get('action') === 'ticket';
    if (req.method() !== 'GET' && !ticketLookup) { writes.push(req.method() + ' ' + url.pathname); return route.fulfill({ status: 403, json: { error: 'Test blocks writes' } }); }
    if (url.pathname === '/api/markets' && url.searchParams.get('view') === 'contract') {
      const m = markets.find(x => x.ticker === url.searchParams.get('ticker'));
      return route.fulfill({ json: { contract: { ...m, rules_primary: 'Fixture rule' }, retrieved: new Date().toISOString() } });
    }
    const data: Record<string, unknown> = {
      '/api/markets': { markets }, '/api/opportunities': { opportunities: [] },
      '/api/best_trade': { available: false, status: 'NO QUALIFIED TRADE AVAILABLE' }, '/api/agents': { agents: [] },
      '/api/portfolio': null, '/api/health': { feeds: [] }, '/api/calibration': null,
      '/api/kill_switch': { is_halted: false }, '/api/settings/kalshi': { connected: false },
    };
    return route.fulfill({ json: data[url.pathname] ?? {} });
  });
  return writes;
}

test('100¢ NO can be reviewed, nothing is preselected, and Review bet always scrolls to the panel', async ({ page }) => {
  const writes = await setup(page);
  await page.goto('/');
  const overview = page.getByRole('region', { name: 'Find bets', exact: true });
  const card = overview.getByRole('article', { name: 'Fixture Miami high 75' });
  await expect(card.getByText(/Miami · KMIA station/)).toBeVisible();
  await card.getByRole('button', { name: 'Review bet' }).click();
  const desk = page.getByRole('region', { name: 'Contract research desk' });
  await expect(desk.getByRole('heading', { name: 'Fixture Miami high 75' })).toBeInViewport();
  const review = page.getByRole('region', { name: 'Contract review' });
  await expect(review.getByText(/Nothing is picked or recommended/)).toBeVisible();
  await expect(review.getByRole('button', { pressed: true })).toHaveCount(0);
  const no = review.getByRole('button', { name: /Review NO/ });
  await expect(no).toBeEnabled();
  await expect(review.getByText(/costs \$1\.00 to win \$1\.00/)).toBeVisible();
  await no.click();
  await expect(review.getByRole('button', { name: /Your pick: NO/ })).toHaveAttribute('aria-pressed', 'true');
  await review.getByLabel('Example contract quantity').fill('3');
  await expect(review.locator('[aria-label="Illustrative payout calculation"]')).toContainText('$0.00');
  // Scroll away, then tap Review bet on the same card again: the panel must come back into view.
  await card.scrollIntoViewIfNeeded();
  await expect(desk.getByRole('heading', { name: 'Fixture Miami high 75' })).not.toBeInViewport();
  await card.getByRole('button', { name: 'Review bet' }).click();
  await expect(desk.getByRole('heading', { name: 'Fixture Miami high 75' })).toBeInViewport();
  expect(writes).toEqual([]);
});
