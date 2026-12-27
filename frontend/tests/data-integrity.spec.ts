import { expect, test, type Locator, type Page } from '@playwright/test';
import { privateOwnerFixture } from './private-owner-fixture';

// All account responses are synthetic. Kalshi navigation is fulfilled locally;
// no exchange account is accessed and no order is submitted.
test.use({ serviceWorkers: 'block' });

const TICKER = 'KXHIGHCHI-99DEC20-B45.5';
const EVENT = 'KXHIGHCHI-99DEC20';
const TITLE = 'Fixture Chicago high 45–46°F on Dec 20, 2099';
const CLOSE = '2099-12-21T05:59:00Z';
type Mode = 'active' | 'closed' | 'empty';

async function setup(page: Page, mode: Mode = 'active', validation: 'missing' | 'research_only' = 'research_only') {
  const owner = await privateOwnerFixture(page);
  const outbound: string[] = [];
  const writes: string[] = [];
  const empty = mode === 'empty';
  const market = () => ({
    ticker: TICKER, event_ticker: EVENT, title: TITLE, yes_sub_title: '45° to 46°',
    category: 'Climate and Weather', status: 'active', is_stale: false,
    fetched_at: new Date().toISOString(), close_time: CLOSE,
    yes_bid: empty ? '0' : '0.39', yes_ask: empty ? '1' : '0.40',
    no_bid: empty ? '0' : '0.60', no_ask: empty ? '1' : '0.61',
  });
  await page.context().route(/^https:\/\/(?:www\.)?kalshi\.com\//, route => {
    outbound.push(route.request().url());
    return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Fixture only</title><p>No exchange request was sent.</p>' });
  });
  await page.route('https://weatheredge.bridgebox.ai/**', route => route.abort());
  await page.route('**/api/markets**', route => {
    const params = new URL(route.request().url()).searchParams;
    const view = params.get('view');
    if (route.request().method() !== 'GET') {
      // An existing read-only weather ticket lookup uses POST.
      if (!(view === 'weatheredge' && params.get('action') === 'ticket')) writes.push(route.request().method() + ' markets');
      return route.fulfill({ status: 403, json: { error: 'Fixture blocks writes and external lookups' } });
    }
    const retrieved = new Date().toISOString();
    if (view === 'weather_odds') {
      const badBook = mode !== 'active';
      return route.fulfill({ json: {
        ...(validation === 'missing' ? {} : { validation: { status: 'research_only', reason: 'Live weather probabilities have not been validated against enough out-of-sample settlements.' } }),
        event: EVENT, retrieved, quotes_fetched_at: retrieved,
        city: { key: 'chi', name: 'Chicago', station: 'KMDW' },
        climate_day: { date: '2099-12-20', start: '2099-12-20T06:00:00Z', end: '2099-12-21T06:00:00Z' },
        model: { over: false, hours_left: 24, forecast: { mu: 46, sigma: 2.75, spread: 1, models: 1 }, models: [{ id: 'nws', label: 'NWS', max: 46, bias: 0.8, mae: 2.2, biasSource: 'default' }] },
        contracts: [{
          ticker: TICKER, label: '45° to 46°', status: mode === 'closed' ? 'closed' : 'active',
          // A newer closed response must override an earlier active market-list snapshot.
          close_time: mode === 'closed' ? new Date(Date.now() - 60_000).toISOString() : CLOSE,
          strike_type: 'between', floor_strike: 45, cap_strike: 46,
          pick: 'YES', conflict: false, model_yes: badBook ? 1 : 0.6,
          market_yes: badBook ? 0.5 : 0.395, gap: badBook ? 0.5 : 0.205,
          yes_bid: badBook ? 0 : 0.39, yes_ask: badBook ? 1 : 0.40,
          no_bid: badBook ? 0 : 0.60, no_ask: badBook ? 1 : 0.61,
          edge: { yes: { edgeAfterFee: 0.18, roi: 0.4 } },
        }],
      } });
    }
    if (view === 'contract') return route.fulfill({ json: { contract: { ...market(), rules_primary: 'Fixture settlement rule for ' + TICKER }, retrieved } });
    if (view) return route.fulfill({ status: 503, json: { error: 'No other fixture research feed' } });
    return route.fulfill({ json: { markets: [market()] } });
  });
  await page.route('**/api/portfolio**', route => {
    if (route.request().method() !== 'GET') {
      writes.push(route.request().method() + ' portfolio');
      return route.fulfill({ status: 403, json: { error: 'Fixture blocks account writes' } });
    }
    return route.fulfill({ json: {
      status: 'verified_live', available_cash: '100.00', portfolio_value: '4.00', total_equity: '104.00',
      total_cost_basis: '4.00', total_open_risk: '4.00', open_positions_count: 1,
      positions: [{ ticker: TICKER, title: TITLE, yes_sub_title: '45° to 46°', side: 'YES', contracts: '10.00',
        cost_basis: '4.00', cost_basis_excludes_fees: true, avg_entry: '0.40', max_payout: '10.00' }],
      positions_complete: true, orders: [], resting_orders: [], recent_fills: [], verified_at: new Date().toISOString(),
    } });
  });
  return { owner, outbound, writes };
}

test('Astra reviews only the dated public comparison and cannot change the decision', async ({ page }) => {
  await setup(page);
  const calls: any[] = [];
  await page.route('**/api/markets?view=astra', route => {
    calls.push(route.request().postDataJSON());
    return route.fulfill({ json: { model: 'gpt-6.3-astra', verified: false, probability_weight: 0,
      review: { flag: 'clear', summary: 'Synthetic review', challenge: 'Sample size', checks: ['Check timing'],
        sources: [2], limitations: 'Paper test' } } });
  });
  await page.goto('/');
  await page.getByText('See model results · Dec 20 audit').click();
  const scores = page.getByRole('table', { name: 'Brier scores' });
  await expect(scores).toContainText('0.3041');
  await expect(scores).toContainText('0.2896');
  await expect(page.getByText(/won 5 of 14 paper trades/)).toContainText('-$1.66');
  const replay = page.getByRole('region', {name: '15-minute replay'});
  await expect(replay).toBeHidden();
  await page.getByText('Archived 15-minute studies', { exact: true }).click();
  await expect(replay).toContainText('8,578 of 10,492');
  await expect(replay).toContainText('-$277.453');
  await expect(replay).toContainText('222 apparent gaps');
  await expect(replay).toContainText('-$10.59');
  await expect(replay).toContainText('0 gaps survived');
  const prices = page.getByRole('region', {name: 'Coinbase price study'});
  await expect(prices).toContainText('0 of 5,255');
  await expect(prices).toContainText('0.146¢');
  await prices.getByText('Compare both test weeks').click();
  await expect(prices.getByText(/Dropping one date/)).toBeVisible();
  for (const [time, net] of [['10', '-$275.547'], ['2', '-$186.471'], ['5', '-$277.453']]) {
    await replay.getByRole('button', {name: time+' min left', exact:true}).click();
    await expect(replay).toContainText(net);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  expect(calls).toEqual([]);
  const audit = page.getByRole('region', { name: 'Astra · Model audit' });
  await audit.getByRole('button', { name: 'Review with Astra' }).click();
  await expect(audit).toContainText('Synthetic review');
  expect(calls).toHaveLength(1);
  expect(Object.keys(calls[0]).sort()).toEqual(['domain', 'evidence']);
  expect(calls[0].domain).toBe('calibration');
  expect(calls[0].evidence).toHaveLength(6);
  expect(calls[0].evidence[5]).toContain('0 of 5255');
  expect(calls[0].evidence[5]).toContain('Fills unverified');
  expect(JSON.stringify(calls)).not.toContain(TICKER);
  await expect(page.getByText('NO QUALIFIED OPPORTUNITY', { exact: true })).toBeVisible();
});

const card = (page: Page) => page.getByRole('article', { name: TITLE, exact: true });
const stat = (live: Locator, name: string) => live.locator('dl > div').filter({ hasText: name }).locator('dd');
function exactDestination(href: string, side: string | null) {
  const url = new URL(href);
  expect(url.origin).toBe('https://kalshi.com');
  expect(url.pathname.split('/').filter(Boolean).at(-1)).toBe(EVENT.toLowerCase());
  expect(url.searchParams.get('op_market_ticker')).toBe(TICKER);
  expect(url.searchParams.get('op_order_side')).toBe(side);
}

for (const validation of ['missing', 'research_only'] as const) {
  test(`${validation} model validation cannot create a pick, but quotes and an explicit exact-contract review remain available`, async ({ page }) => {
    const state = await setup(page, 'active', validation);
    await page.goto('/');
    const entry = card(page), odds = entry.getByLabel('Live odds');
    await expect(odds).toContainText('Research only · No pick');
    await expect(odds).toContainText('60%');
    await expect(odds).toContainText('model YES estimate');
    await expect(odds).not.toContainText(/Pick YES|Pick NO|chance to win|Estimated edge/);
    await expect(odds).not.toHaveClass(/border-emerald/);
    await expect(entry.locator('[aria-label$="quote, model pick"]')).toHaveCount(0);
    await expect(entry.getByLabel('YES quote', { exact: true })).toContainText('40¢');
    await expect(entry.getByLabel('NO quote', { exact: true })).toContainText('61¢');
    const filter = page.getByRole('button', { name: /Likely winners only/ });
    await expect(filter).toHaveText('Likely winners only · 0');
    await filter.click();
    await expect(entry).toHaveCount(0);
    await filter.click();
    await expect(entry).toBeVisible();
    const direct = entry.getByRole('link', { name: 'Open in Kalshi', exact: true });
    exactDestination((await direct.getAttribute('href'))!, null);

    await entry.getByRole('button', { name: 'Review bet', exact: true }).click();
    const weather = page.getByRole('region', { name: 'Weather estimates', exact: true });
    await expect(weather).toContainText('Weather research');
    await expect(weather).toContainText('YES research estimate');
    await expect(weather).toContainText('Validated edge');
    await expect(weather).toContainText('Unavailable');
    await expect(weather).not.toContainText(/Pick YES|Pick NO|win chance/);
    const review = page.getByRole('region', { name: 'Contract review', exact: true });
    await expect(review.getByRole('button', { pressed: true })).toHaveCount(0);
    await review.getByRole('button', { name: /Review NO/ }).click();
    const link = review.getByRole('link', { name: 'Continue on Kalshi', exact: true });
    exactDestination((await link.getAttribute('href'))!, 'no');
    const pending = page.waitForEvent('popup');
    await link.click();
    const popup = await pending;
    await popup.waitForLoadState('domcontentloaded');
    exactDestination(popup.url(), 'no');
    expect(state.outbound).toHaveLength(1);
    expect(state.writes).toEqual([]);
    await popup.close();
  });
}

for (const mode of ['closed', 'empty'] as const) {
  test(`${mode} weather book cannot display a 50% midpoint, 100% forecast or zero-price sale loss`, async ({ page }) => {
    const state = await setup(page, mode);
    await page.goto('/');
    const entry = card(page), odds = entry.getByLabel('Live odds');
    await expect(odds).toContainText('Estimate unavailable');
    await expect(odds).not.toContainText(/50%|100%|Pick YES|Pick NO|Estimated edge/);
    await entry.getByRole('button', { name: 'Review bet', exact: true }).click();
    const weather = page.getByRole('region', { name: 'Weather estimates', exact: true });
    await expect(weather).toBeVisible();
    await expect(weather).not.toContainText(/50%|100%/);
    const bracket = weather.getByRole('row').filter({ hasText: '45° to 46°' });
    await expect(bracket).toContainText('No pick');
    await expect(bracket).not.toContainText(/50%|100%/);

    await page.goto('/?tab=portfolio');
    await expect(page.getByRole('heading', { name: 'My bets', exact: true })).toBeVisible();
    const risk = page.getByLabel('Position exposure');
    await expect(risk).toContainText('100.0% of open cost');
    await risk.locator('summary').click();
    await expect(risk).toContainText('settlement loss up to $4.00');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
    const holding = page.getByRole('region', { name: 'Current bets', exact: true }).getByRole('article').filter({ hasText: TICKER });
    const live = holding.getByLabel('Live position data');
    await expect(live).toBeVisible();
    await expect(live).toContainText(mode === 'closed' ? 'Awaiting Kalshi settlement' : 'Live values unavailable');
    for (const name of ['Model estimate YES', 'Kalshi midpoint YES', 'Quoted sell price', 'Value at quoted bid', 'Quoted value vs paid', 'Model expected result'])
      await expect(stat(live, name)).toHaveText('Unavailable');
    await expect(live).not.toContainText(/50%|100%|−\$4\.00/);
    await expect(stat(live, 'Avg price paid')).toHaveText('40¢');
    expect(state.writes).toEqual([]);
  });
}

for (const validation of ['missing', 'research_only'] as const) {
  test(`${validation} Bitcoin validation cannot create recommendation cues in cards or the likely-winner filter`, async ({ page }) => {
    const owner = await privateOwnerFixture(page);
    const market = {
      ticker: 'KXBTC-99DEC2020-B45350', event_ticker: 'KXBTC-99DEC2020', title: 'Fixture unvalidated Bitcoin range',
      category: 'Crypto', status: 'active', is_stale: false, fetched_at: new Date().toISOString(),
      yes_sub_title: '$45,300 to $45,399.99', yes_bid: '0.49', yes_ask: '0.50', no_bid: '0.50', no_ask: '0.51',
      close_time: CLOSE,
    };
    const research = {
      ...(validation === 'missing' ? {} : { validation: { status: 'research_only' } }),
      ticker: market.ticker, model: 'crypto_diffusion_v1_no_research', action: 'BUY_NO', category: 'CANDIDATE',
      estimated_probability: '0.7584', conservative_probability: '0.7184', conservative_edge: '0.1834',
      entry_price: '0.5100', max_entry_price: '0.5100', evidence_summary: 'Unvalidated synthetic BTC research',
    };
    const writes: string[] = [];
    await page.route('**/api/markets**', route => {
      if (route.request().method() !== 'GET') {
        writes.push(route.request().method());
        return route.fulfill({ status: 403, json: { error: 'Fixture blocks writes' } });
      }
      const view = new URL(route.request().url()).searchParams.get('view');
      return route.fulfill({ json: view === 'contract'
        ? { contract: market, retrieved: new Date().toISOString() } : { markets: [market] } });
    });
    // Exercise both opportunity sources. Neither is eligible without validation.
    await page.route('**/api/opportunities**', route => route.fulfill({ json: { opportunities: [research], likelyWinners: [research] } }));
    await page.goto('/');
    const entry = page.getByRole('article', { name: market.title, exact: true });
    await expect(entry).toBeVisible();
    await expect(entry.locator('[aria-label$="quote, model pick"]')).toHaveCount(0);
    await expect(entry).not.toContainText(/75\.8%|win chance|More likely to win|Model estimate/);
    await expect(entry.getByLabel('YES quote', { exact: true })).toContainText('50¢');
    await expect(entry.getByLabel('NO quote', { exact: true })).toContainText('51¢');
    const link = entry.getByRole('link', { name: 'Open in Kalshi', exact: true });
    const destination = new URL((await link.getAttribute('href'))!);
    expect(destination.searchParams.get('op_market_ticker')).toBe(market.ticker);
    expect(destination.searchParams.get('op_order_side')).toBeNull();
    const filter = page.getByRole('button', { name: /Likely winners only/ });
    await expect(filter).toHaveText('Likely winners only · 0');
    await filter.click();
    await expect(entry).toHaveCount(0);
    await filter.click();
    await entry.getByRole('button', { name: 'Review bet', exact: true }).click();
    const desk = page.getByRole('region', { name: 'Contract research desk', exact: true });
    await expect(desk.getByRole('region', { name: 'Contract review', exact: true })).toBeVisible();
    await expect(desk).not.toContainText(/Model review \(uncertified\)|75\.8% win chance/);
    expect(writes).toEqual([]);
    expect(owner.requests.filter(r => r.method !== 'GET')).toEqual([]);
  });
}
