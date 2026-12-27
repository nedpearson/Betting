import { expect, test } from '@playwright/test';
import { daily, durationOnly, expectNoShortPredictions, setupBoard, short } from './quarter-fixture';

test.use({ serviceWorkers: 'block' });

test('automatic updates retry the daily weather stations without polling quarter forecasts or starting paid reviews', async ({ page }) => {
  const { board, weather, calls } = await setupBoard(page);
  const stations = ['KXHIGHCHI', 'KXHIGHNY', 'KXHIGHMIA', 'KXHIGHLAX'].map(series => series + '-26DEC26');
  await expect.poll(() => calls.weather).toEqual(expect.arrayContaining(stations));
  await expect(board.getByRole('region', { name: 'Weather picks', exact: true })).toBeVisible();
  const before = calls.weather.length;
  const reads = calls.reads;
  // Advance past both the normal 30-second price poll and the next 15-minute window.
  await page.clock.fastForward(901_000);
  await expect.poll(() => calls.reads).toBeGreaterThan(reads);
  await expect.poll(() => calls.weather.slice(before)).toEqual(expect.arrayContaining(stations));
  await expect(weather).toBeVisible();
  await expectNoShortPredictions(page);
  await expect(board.getByRole('article', { name: /^Short / })).toHaveCount(0);
  expect(calls.catalog).toEqual([]);
  expect(calls.forbidden).toEqual([]);
});

test('missing weather prices never promote short candidates as fallback picks', async ({ page }) => {
  const { board, weather, calls, feed } = await setupBoard(page);
  const refresh = page.getByRole('button', { name: 'Refresh all market data and portfolios' });
  feed.markets = [short, durationOnly];
  await refresh.click();
  await expect(weather).toHaveCount(0);
  await expect(board.getByRole('article')).toHaveCount(0);
  await expect(board.getByRole('region', { name: 'Weather picks', exact: true })).toBeVisible();
  await expectNoShortPredictions(page);

  feed.markets = [short, durationOnly, daily];
  await refresh.click();
  await expect(weather).toBeVisible();
  await expect(board.getByRole('article')).toHaveCount(1);
  await expectNoShortPredictions(page);
  expect(calls.forbidden).toEqual([]);
});
