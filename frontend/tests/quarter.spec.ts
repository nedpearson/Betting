import { expect, test } from '@playwright/test';
import { openMoreSection, openPrimary } from './navigation';
import { asOf, expectNoShortPredictions, setupBoard, short } from './quarter-fixture';

test.use({ serviceWorkers: 'block' });

test('Discover loads a short quote only on request and leaves side selection to the user', async ({ page, isMobile }) => {
  const { weather, calls } = await setupBoard(page);
  const event = { title: 'Bitcoin exchange example', category: 'Crypto', event_ticker: short.event_ticker, series_ticker: 'KXBTC15M' };
  await page.route('**/api/markets**', route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get('view') === 'catalog') return route.fulfill({ json: { events: [event], cursor: '', retrieved: asOf } });
    if (params.get('view') === 'contracts' && params.get('event') === event.event_ticker)
      return route.fulfill({ json: { contracts: [short], cursor: '' } });
    return route.fallback();
  });

  await openMoreSection(page, isMobile, 'Browse all markets');
  const panel = page.getByRole('region', { name: 'BridgeBox Discover' });
  await expect(panel).toBeVisible();
  await expectNoShortPredictions(page);
  expect(calls.catalog).toEqual([]);
  await panel.getByRole('button', { name: 'Load exchange event catalog' }).click();
  await panel.getByRole('button', { name: /Bitcoin exchange example/ }).click();
  const summary = panel.locator('summary').filter({ hasText: short.title });
  await expect(summary).toContainText('YES midpoint 64.5%');
  await expect(summary).toContainText('NO midpoint 35.5%');
  await summary.click();
  await expect(panel.getByText(short.rules_primary, { exact: true })).toBeVisible();
  const review = panel.getByRole('region', { name: 'Contract review', exact: true });
  await expect(review.getByRole('button', { pressed: true })).toHaveCount(0);
  const link = review.getByRole('link', { name: 'Continue on Kalshi' });
  const target = 'https://kalshi.com/markets/kxbtc15m/btc-15-min/kxbtc15m-26dec261300?op_market_ticker=' + short.ticker;
  await expect(link).toHaveAttribute('href', target);
  await review.getByRole('button', { name: /Review YES/ }).click();
  await expect(link).toHaveAttribute('href', target + '&op_order_side=yes');
  await expectNoShortPredictions(page);
  await openPrimary(page, isMobile, 'Find bets');
  await expect(weather).toBeVisible();
  await expect(page.getByText(short.title)).toHaveCount(0);
  expect(calls.catalog).toEqual(['catalog', 'contracts']);
  expect(calls.forbidden).toEqual([]);
});
