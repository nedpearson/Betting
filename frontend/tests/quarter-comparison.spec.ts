import { expect, test } from '@playwright/test';
import { openPrimary } from './navigation';
import { PRIVATE_WATCHLIST_KEY } from './private-owner-fixture';
import { asOf, expectNoShortPredictions, setupBoard, short } from './quarter-fixture';

test.use({ serviceWorkers: 'block' });

test('an existing saved short contract stays accessible without reviving a prediction or preselecting a side', async ({ page, isMobile }) => {
  const { board, weather, calls } = await setupBoard(page, [short.ticker]);
  await page.route('**/api/markets**', route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get('view') !== 'contract' || params.get('ticker') !== short.ticker) return route.fallback();
    return route.fulfill({ json: { contract: short, retrieved: asOf } });
  });
  await openPrimary(page, isMobile, 'Saved');
  const saved = page.getByRole('region', { name: 'Saved bets' });
  const card = saved.getByRole('article', { name: short.title, exact: true });
  await expect(card.getByLabel('YES quote', { exact: true })).toContainText('65¢');
  await expect(card.getByLabel('NO quote', { exact: true })).toContainText('36¢');
  await expect(card.getByRole('link', { name: 'Open in Kalshi' })).not.toHaveAttribute('href', /op_order_side/);
  await card.getByRole('button', { name: 'Review bet' }).click();
  const review = page.getByRole('region', { name: 'Contract review', exact: true });
  await expect(review).toContainText(short.ticker);
  await expect(review.getByRole('button', { pressed: true })).toHaveCount(0);
  await expectNoShortPredictions(page);

  await openPrimary(page, isMobile, 'Find bets');
  await expect(weather).toBeVisible();
  await expect(board.getByText(short.title)).toHaveCount(0);
  await expectNoShortPredictions(page);
  expect(await page.evaluate(key => localStorage.getItem(key), PRIVATE_WATCHLIST_KEY)).toBe(JSON.stringify([short.ticker]));
  expect(calls.forbidden).toEqual([]);
});
