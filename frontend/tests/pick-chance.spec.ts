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
    ticker: c.ticker, title: 'Miami high ' + c.label, yes_sub_title: c.label, category: 'Weather', status: 'active', is_stale: false, fetched_at: new Date().toISOString(),
    yes_bid: (1 - c.no_ask).toFixed(2), yes_ask: String(c.yes_ask), no_ask: String(c.no_ask), close_time: '2099-12-19T05:00:00Z',
  }));
  await privateOwnerFixture(page);
  await page.route('https://weatheredge.bridgebox.ai/**', route => route.abort());
  await page.route('**/api/markets**', route => {
    const params = new URL(route.request().url()).searchParams;
    const retrieved = new Date().toISOString();
    if (params.get('view') === 'weather_odds') return route.fulfill({ json: {
      validation: { status: 'validated' }, // Synthetic fixture tests allowed pick presentation, not live model validation.
      contracts: contracts.map((c, i) => ({ ...c, status: 'active', yes_bid: Number(markets[i].yes_bid), close_time: markets[i].close_time })),
      event: 'KXHIGHMIA-99DEC18', retrieved, quotes_fetched_at: retrieved, city: { key: 'mia', name: 'Miami', station: 'KMIA' },
      model: { hours_left: 24, forecast: { mu: 78, models: 12, sigma: 2, spread: 1 } },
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
  await expect(no.locator('[id^="tap-"]')).toContainText(/confirm NO.*77° to 78°.*51¢.*72%/i);
  await expect(yes.getByLabel('Live odds')).toContainText(/Pick YES.*23%/i);
  await expect(skip.getByLabel('Live odds')).toContainText(/No pick/i);
  await expect(skip).not.toContainText(/confirm (YES|NO)/i);
  expect(await no.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);

  const filter = page.getByRole('button', { name: /Likely winners only/ });
  await expect(filter).toHaveText('Likely winners only · 1');
  await filter.click();
  await expect(no).toContainText('53.5¢ including a conservative whole-cent fee allowance');
  await expect(no).toContainText('+18.5¢ after costs');
  await expect(yes).toHaveCount(0);
  await expect(skip).toHaveCount(0);
  await filter.click();
  await expect(yes).toBeVisible();

  await no.screenshot({ path: test.info().outputPath('no-pick-card.png'), animations: 'disabled' });
  await no.getByRole('button', { name: 'Review bet' }).click();
  const review = page.getByRole('region', { name: 'Weather estimates' });
  await expect(review).toContainText(/NO win chance.*72%/i);
  await expect(review).toContainText('NO costs 51¢');
  await expect(review.getByRole('row').filter({ hasText: contracts[0].label })).toContainText('72%');
  await expect(page.getByRole('region', { name: 'Contract review' }).getByRole('button', { pressed: true })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
});

test('an explicitly validated synthetic Bitcoin NO fixture is visible only on the likely winners board', async ({ page }) => {
  const market = {
    ticker: 'KXBTC-99DEC1720-B45350', title: 'Bitcoin price range', category: 'Crypto', status: 'active',
    yes_sub_title: '$45,300 to $45,399.99', is_stale: false, fetched_at: new Date().toISOString(),
    yes_ask: '0.50', yes_bid: '0.49', no_ask: '0.51', close_time: '2099-12-19T05:00:00Z',
  };
  const research = {
    validation: { status: 'validated' }, // Synthetic positive path only; production BTC research is unvalidated.
    ticker: market.ticker, model: 'crypto_diffusion_v1_no_research', action: 'BUY_NO', category: 'CANDIDATE',
    estimated_probability: '0.7584', conservative_probability: '0.7184', conservative_edge: '0.1834',
    entry_price: '0.5100', max_entry_price: '0.5100', evidence_summary: 'Experimental BTC screen',
  };
  await privateOwnerFixture(page);
  await page.route('**/api/markets**', route => route.fulfill({ json: { markets: [market] } }));
  await page.route('**/api/opportunities**', route => route.fulfill({ json: { opportunities: [], likelyWinners: [research] } }));
  await page.goto('/');
  const card = page.getByRole('article', { name: market.title, exact: true });
  const filter = page.getByRole('button', { name: /Likely winners only/ });
  await expect(filter).toHaveText('Likely winners only · 1');
  await expect(card).toBeVisible();
  await expect(card).not.toContainText('Model estimate');
  await filter.click();
  await expect(card).toContainText('NO · 75.8% win chance');
  await expect(card).toContainText('53.5¢ incl. estimated fee');
  await expect(card.getByLabel('NO quote, model pick')).toContainText('51¢');
  await filter.click();
  await expect(card).not.toContainText('Model estimate');
});
