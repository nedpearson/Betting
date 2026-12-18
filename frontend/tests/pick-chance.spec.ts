import { expect, test } from '@playwright/test';
import { privateOwnerFixture } from './private-owner-fixture';

test.use({ serviceWorkers: 'block' });

test('weather picks show the win chance, market estimate and gap for the same side', async ({ page }) => {
  const contracts = [
    { ticker: 'KXHIGHMIA-99DEC18-B77.5', label: '77° to 78°', pick: 'NO', model_yes: 0.28, market_yes: 0.495,
      strike_type: 'between', floor_strike: 77, cap_strike: 78, gap: -0.215, yes_ask: 0.50, no_ask: 0.51, edge: { no: { edgeAfterFee: 0.19, roi: 0.36 } } },
    { ticker: 'KXHIGHMIA-99DEC18-B79.5', label: '79° to 80°', pick: 'YES', model_yes: 0.23, market_yes: 0.14,
      gap: 0.09, yes_ask: 0.15, no_ask: 0.87, edge: { yes: { edgeAfterFee: 0.07, roi: 0.44 } } },
    { ticker: 'KXHIGHMIA-99DEC18-B81.5', label: '81° to 82°', pick: null, conflict: true, model_yes: 0.02,
      market_yes: 0.35, gap: -0.33, yes_ask: 0.36, no_ask: 0.66 },
  ];
  const markets = contracts.map(c => ({
    ticker: c.ticker, title: 'Miami high ' + c.label, yes_sub_title: c.label, category: 'Weather', status: 'active',
    yes_bid: (1 - c.no_ask).toFixed(2), yes_ask: String(c.yes_ask), no_ask: String(c.no_ask), close_time: '2099-12-19T05:00:00Z',
  }));
  await privateOwnerFixture(page);
  await page.route('https://weatheredge.bridgebox.ai/**', route => route.abort());
  await page.route('**/api/markets**', route => {
    const params = new URL(route.request().url()).searchParams;
    const retrieved = new Date().toISOString();
    if (params.get('view') === 'weather_odds') return route.fulfill({ json: {
      contracts, retrieved, city: { name: 'Miami', station: 'KMIA' }, model: { hours_left: 24 },
      climate_day: { date: '2099-12-18', start: '2099-12-18T05:00:00Z', end: markets[0].close_time },
    } });
    if (params.get('view') === 'contract') return route.fulfill({ json: {
      contract: markets.find(m => m.ticker === params.get('ticker')), retrieved,
    } });
    if (params.has('view')) return route.fulfill({ status: 503, json: {} });
    return route.fulfill({ json: { markets } });
  });
  await page.goto('/');
  const [no, yes, skip] = markets.map(m => page.getByRole('article', { name: m.title, exact: true }));
  const odds = no.getByLabel('Live odds');
  for (const text of ['Pick NO', '72%', 'Kalshi NO', '50.5%', '+21.5 pts']) await expect(odds).toContainText(text);
  await expect(odds).not.toContainText('28%');
  await expect(odds).toContainText('NO wins if the official high is below 77°F or above 78°F.');
  await expect(yes.getByLabel('Live odds')).toContainText('more likely to lose than win');
  await expect(no.getByLabel('NO quote, model pick')).toContainText('51¢');
  await expect(no.locator('[id^="tap-"]')).toContainText(/tap No.*72%/i);
  await expect(yes.getByLabel('Live odds')).toContainText(/Pick YES.*23%/i);
  await expect(skip.getByLabel('Live odds')).toContainText(/No pick/i);
  await expect(skip).not.toContainText(/tap (Yes|No)/i);
  expect(await no.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);

  await no.screenshot({ path: test.info().outputPath('no-pick-card.png'), animations: 'disabled' });
  await no.getByRole('button', { name: 'Review bet' }).click();
  const review = page.getByRole('region', { name: 'Recommended odds' });
  await expect(review).toContainText(/NO win chance.*72%/i);
  await expect(review).toContainText('NO costs 51¢');
  await expect(review.getByRole('row').filter({ hasText: contracts[0].label })).toContainText('72%');
  await expect(page.getByRole('region', { name: 'Contract review' }).getByRole('button', { pressed: true })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
});
