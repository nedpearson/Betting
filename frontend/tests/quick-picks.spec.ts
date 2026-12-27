import { expect, test } from '@playwright/test';
import { daily, durationOnly, expectNoShortPredictions, longer, setupBoard, short } from './quarter-fixture';

test.use({ serviceWorkers: 'block' });

test('Find bets keeps daily highs and excludes short candidates across filters and search', async ({ page }) => {
  const { board, weather, calls } = await setupBoard(page);
  const cards = board.getByRole('article');
  const all = board.getByLabel('Market categories').getByRole('button', { name: 'All', exact: true });
  await all.click();
  await expect(cards).toHaveCount(2);
  await expect(cards.first()).toHaveAttribute('aria-label', daily.title);
  await expect(board.getByRole('article', { name: longer.title })).toBeVisible();
  await expectNoShortPredictions(page);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);

  await board.getByRole('button', { name: 'Weather', exact: true }).click();
  await expect(weather).toBeVisible();
  await expect(cards).toHaveCount(1);
  await all.click();
  const search = board.getByRole('textbox', { name: 'Search markets' });
  for (const market of [short, durationOnly]) {
    await search.fill(market.ticker);
    await expect(cards).toHaveCount(0);
  }
  await search.fill('');
  const winners = board.getByRole('button', { name: /Likely winners only/ });
  await winners.click();
  await expect(cards).toHaveCount(0);
  await winners.click();
  await expect(weather).toBeVisible();
  await expectNoShortPredictions(page);
  expect(calls.forbidden).toEqual([]);
});

test('refreshing prices never adds the next short window to the board', async ({ page }) => {
  const { board, weather, calls, feed } = await setupBoard(page);
  await board.getByLabel('Market categories').getByRole('button', { name: 'All', exact: true }).click();
  const yes = weather.getByLabel('YES quote', { exact: true });
  await expect(yes).toContainText('65¢');
  const next = { ...short, ticker: 'KXETH15M-26DEC261315-15', event_ticker: 'KXETH15M-26DEC261315',
    title: 'Next Ethereum window', close_time: '2026-12-26T18:15:00Z' };
  feed.markets = [next, { ...daily, yes_bid: '0.38', yes_ask: '0.39', no_bid: '0.61', no_ask: '0.62' }];
  await page.getByRole('button', { name: 'Refresh all market data and portfolios' }).click();
  await expect(yes).toContainText('39¢');
  await expect(board.getByRole('article')).toHaveCount(1);
  await expect(board.getByText(next.title)).toHaveCount(0);
  await expectNoShortPredictions(page);
  expect(calls.forbidden).toEqual([]);
});
