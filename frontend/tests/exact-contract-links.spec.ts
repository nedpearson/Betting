import { expect, test, type Locator, type Page } from '@playwright/test';
import { isOwnerSession, ownerSession, seedPrivateWatchlist } from './private-owner-fixture';

// Every account/API response is a fixture. Outgoing Kalshi pages are intercepted
// before navigation: these tests never access an exchange account or place orders.
test.use({ serviceWorkers: 'block' });

const MIAMI_73 = {
  ticker: 'KXHIGHMIA-99DEC19-B73.5', event_ticker: 'KXHIGHMIA-99DEC19',
  title: 'Fixture Miami high 73–74°F on Dec 19, 2099', yes_sub_title: '73° to 74°',
  city: 'Miami', station: 'KMIA', cityKey: 'mia', date: '2099-12-19',
  start: '2099-12-19T05:00:00Z', close_time: '2099-12-20T04:59:00Z',
  yes_bid: '0.54', yes_ask: '0.57', no_bid: '0.43', no_ask: '0.46',
  pick: 'NO' as const, probability: 0.25, floor: 73, cap: 74,
};
const MIAMI_71 = {
  ...MIAMI_73, ticker: 'KXHIGHMIA-99DEC19-B71.5',
  title: 'Fixture Miami high 71–72°F on Dec 19, 2099', yes_sub_title: '71° to 72°',
  yes_bid: '0.33', yes_ask: '0.34', no_bid: '0.66', no_ask: '0.67',
  pick: 'YES' as const, probability: 0.60, floor: 71, cap: 72,
};
const LOS_ANGELES = {
  ...MIAMI_73, ticker: 'KXHIGHLAX-99DEC19-B74.5', event_ticker: 'KXHIGHLAX-99DEC19',
  title: 'Fixture Los Angeles high 74–75°F on Dec 19, 2099', yes_sub_title: '74° to 75°',
  city: 'Los Angeles', station: 'KLAX', cityKey: 'lax',
  start: '2099-12-19T08:00:00Z', close_time: '2099-12-20T07:59:00Z',
  yes_bid: '0.11', yes_ask: '0.12', no_bid: '0.88', no_ask: '0.89',
  pick: 'YES' as const, probability: 0.35, floor: 74, cap: 75,
};
const MIAMI_NEXT_DAY = {
  ...MIAMI_73, ticker: 'KXHIGHMIA-99DEC20-B73.5', event_ticker: 'KXHIGHMIA-99DEC20',
  title: 'Fixture Miami high 73–74°F on Dec 20, 2099', date: '2099-12-20',
  start: '2099-12-20T05:00:00Z', close_time: '2099-12-21T04:59:00Z',
};
const FIXTURES = [MIAMI_73, MIAMI_71, LOS_ANGELES, MIAMI_NEXT_DAY];
type Fixture = typeof FIXTURES[number];

function marketFor(f: Fixture) {
  return {
    ticker: f.ticker, event_ticker: f.event_ticker, title: f.title, yes_sub_title: f.yes_sub_title,
    category: 'Climate and Weather', status: 'active', is_stale: false,
    fetched_at: new Date().toISOString(), close_time: f.close_time,
    yes_bid: f.yes_bid, yes_ask: f.yes_ask, no_bid: f.no_bid, no_ask: f.no_ask,
  };
}

async function setup(page: Page, fixtures: Fixture[] = FIXTURES) {
  const state = {
    writes: [] as string[], outbound: [] as string[], oddsRequests: 0,
    rerank: false, mismatchedDetail: false,
  };
  await seedPrivateWatchlist(page);
  await page.context().route(/^https:\/\/(?:www\.)?kalshi\.com\//, route => {
    state.outbound.push(route.request().url());
    return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Fixture destination only</title><p>No exchange request was sent.</p>' });
  });
  await page.route('https://weatheredge.bridgebox.ai/**', route => route.abort());
  await page.route('**/api/**', async route => {
    if (isOwnerSession(route)) return route.fulfill({ json: ownerSession });
    const req = route.request(), url = new URL(req.url()), view = url.searchParams.get('view');
    // This POST is an existing read-only weather lookup; do not contact its service.
    const ticketRead = url.pathname === '/api/markets' && view === 'weatheredge' && url.searchParams.get('action') === 'ticket';
    if (req.method() !== 'GET') {
      if (!ticketRead) state.writes.push(req.method() + ' ' + url.pathname);
      return route.fulfill({ status: 403, json: { error: 'Fixture blocks writes and external weather lookups' } });
    }
    if (url.pathname === '/api/markets' && view === 'weather_odds') {
      state.oddsRequests++;
      const event = url.searchParams.get('ticker');
      const eventFixtures = fixtures.filter(f => f.event_ticker === event);
      const f = eventFixtures[0];
      if (!f) return route.fulfill({ status: 404, json: { error: 'Unknown fixture event' } });
      const retrieved = new Date().toISOString();
      const contracts = eventFixtures.map(c => {
        const p = state.rerank && c.ticker === MIAMI_73.ticker ? 0.45
          : state.rerank && c.ticker === MIAMI_71.ticker ? 0.95 : c.probability;
        const ask = Number(c.pick === 'YES' ? c.yes_ask : c.no_ask);
        const chance = c.pick === 'YES' ? p : 1 - p;
        const midpoint = (Number(c.yes_bid) + Number(c.yes_ask)) / 2;
        return {
          ticker: c.ticker, label: c.yes_sub_title, status: 'active', close_time: c.close_time,
          pick: c.pick, conflict: false, model_yes: p, market_yes: midpoint, gap: p - midpoint,
          strike_type: 'between', floor_strike: c.floor, cap_strike: c.cap,
          yes_bid: Number(c.yes_bid), yes_ask: Number(c.yes_ask), no_bid: Number(c.no_bid), no_ask: Number(c.no_ask),
          edge: { [c.pick.toLowerCase()]: { edgeAfterFee: chance - ask - Math.ceil(7 * ask * (1 - ask)) / 100 } },
        };
      });
      return route.fulfill({ json: {
        validation: { status: 'validated' }, // Synthetic fixture for exact-link behavior; production remains research_only.
        event, retrieved, quotes_fetched_at: retrieved, contracts,
        city: { key: f.cityKey, name: f.city, station: f.station },
        climate_day: { date: f.date, start: f.start, end: f.close_time },
        model: { over: false, hours_left: 24, forecast: { mu: 73, sigma: 2.5, spread: 1, models: 12 } },
      } });
    }
    if (url.pathname === '/api/markets' && view === 'contract') {
      const f = state.mismatchedDetail ? MIAMI_71 : fixtures.find(x => x.ticker === url.searchParams.get('ticker'));
      if (!f) return route.fulfill({ status: 404, json: { error: 'Unknown fixture contract' } });
      return route.fulfill({ json: {
        contract: { ...marketFor(f), rules_primary: 'Fixture-only rule for ' + f.ticker }, retrieved: new Date().toISOString(),
      } });
    }
    if (url.pathname === '/api/markets' && view) return route.fulfill({ status: 503, json: { error: 'Fixture has no extra research feed' } });
    const data: Record<string, unknown> = {
      '/api/markets': { markets: fixtures.map(marketFor) }, '/api/opportunities': { opportunities: [], likelyWinners: [] },
      '/api/best_trade': { available: false, status: 'NO QUALIFIED TRADE AVAILABLE' }, '/api/agents': { agents: [] },
      '/api/portfolio': null, '/api/health': { feeds: [] }, '/api/calibration': null,
      '/api/kill_switch': { is_halted: true }, '/api/settings/kalshi': { connected: false },
    };
    return route.fulfill({ json: data[url.pathname] ?? {} });
  });
  return state;
}

function assertDestination(href: string, f: Fixture, side?: 'yes' | 'no') {
  const destination = new URL(href);
  expect(destination.origin).toBe('https://kalshi.com');
  expect(destination.pathname.split('/').filter(Boolean).at(-1)).toBe(f.event_ticker.toLowerCase());
  expect(destination.searchParams.get('op_market_ticker')).toBe(f.ticker);
  expect(destination.searchParams.get('op_order_side')).toBe(side ?? null);
}

async function expectDestination(link: Locator, f: Fixture, side?: 'yes' | 'no') {
  await expect(link).toHaveAttribute('href', /op_market_ticker=/);
  assertDestination((await link.getAttribute('href'))!, f, side);
}

const cardFor = (page: Page, f: Fixture) => page.getByRole('article', { name: f.title, exact: true });
const reviewFor = (page: Page) => page.getByRole('region', { name: 'Contract review', exact: true });
const deskFor = (page: Page) => page.getByRole('region', { name: 'Contract research desk', exact: true });

test('adjacent brackets, cities and dates keep their exact contract and picked side', async ({ page }) => {
  const state = await setup(page);
  await page.goto('/');
  for (const f of FIXTURES) {
    const card = cardFor(page, f);
    await expect(card).toContainText(f.yes_sub_title);
    await expect(card).toContainText(f.station + ' station');
    const side = f.pick.toLowerCase() as 'yes' | 'no';
    await expectDestination(card.getByRole('link', { name: 'Open ' + f.pick + ' in Kalshi', exact: true }), f, side);
  }
  // Click the exact card link, but fulfill the new page locally before Kalshi receives it.
  const popupPromise = page.waitForEvent('popup');
  await cardFor(page, MIAMI_73).getByRole('link', { name: 'Open NO in Kalshi', exact: true }).click();
  const popup = await popupPromise;
  await popup.waitForLoadState('domcontentloaded');
  assertDestination(popup.url(), MIAMI_73, 'no');
  expect(state.outbound).toHaveLength(1);
  expect(state.writes).toEqual([]);
  await popup.close();
});

test('review preserves explicit YES/NO and changing contracts clears the old selection', async ({ page }) => {
  const state = await setup(page);
  await page.goto('/');
  await cardFor(page, MIAMI_73).getByRole('button', { name: 'Review bet', exact: true }).click();
  const review = reviewFor(page);
  await expect(review).toBeVisible();
  await expect(review.getByRole('button', { pressed: true })).toHaveCount(0);
  for (const link of await review.getByRole('link', { name: /Kalshi/ }).all()) await expectDestination(link, MIAMI_73);
  await review.getByRole('button', { name: /Review NO/ }).click();
  await expectDestination(review.getByRole('link', { name: /Kalshi/ }), MIAMI_73, 'no');
  await review.getByRole('button', { name: /Review YES/ }).click();
  await expectDestination(review.getByRole('link', { name: /Kalshi/ }), MIAMI_73, 'yes');
  await review.getByLabel('Example contract quantity').fill('3');
  await cardFor(page, MIAMI_71).getByRole('button', { name: 'Review bet', exact: true }).click();
  await expect(deskFor(page).getByRole('heading', { name: MIAMI_71.title, exact: true })).toBeVisible();
  await expect(review).toBeVisible();
  await expect(review.getByRole('button', { pressed: true })).toHaveCount(0);
  await expect(review.getByLabel('Example contract quantity')).toHaveValue('');
  for (const link of await review.getByRole('link', { name: /Kalshi/ }).all()) await expectDestination(link, MIAMI_71);
  await review.getByRole('button', { name: /Review NO/ }).click();
  await expectDestination(review.getByRole('link', { name: /Kalshi/ }), MIAMI_71, 'no');
  expect(state.writes).toEqual([]);
  expect(state.outbound).toEqual([]);
});

test('a mismatched detail response cannot offer another bracket as the selected bet', async ({ page }) => {
  const state = await setup(page);
  state.mismatchedDetail = true;
  await page.goto('/');
  await cardFor(page, MIAMI_73).getByRole('button', { name: 'Review bet', exact: true }).click();
  const desk = deskFor(page);
  await expect(desk.getByRole('heading', { name: MIAMI_73.title, exact: true })).toBeVisible();
  await expect(desk.getByRole('alert')).toContainText('Contract details unavailable');
  await expect(reviewFor(page)).toHaveCount(0);
  await expect(desk.getByRole('link', { name: /Kalshi/ })).toHaveCount(0);
  await expectDestination(cardFor(page, MIAMI_73).getByRole('link', { name: 'Open NO in Kalshi', exact: true }), MIAMI_73, 'no');
  expect(state.writes).toEqual([]);
});

for (const interaction of ['pointer', 'keyboard'] as const) {
  test(`live reranking keeps the ${interaction} target on the same contract`, async ({ page, isMobile }) => {
    test.skip(isMobile, 'Mouse hover and keyboard focus are desktop interaction regressions.');
    await page.clock.install();
    const state = await setup(page, [MIAMI_73, MIAMI_71]);
    await page.goto('/');
    const overview = page.getByRole('region', { name: 'Find bets', exact: true });
    const cards = overview.getByRole('article');
    const target = cardFor(page, MIAMI_73).getByRole('link', { name: 'Open NO in Kalshi', exact: true });
    await expect(target).toBeVisible();
    await expect(cardFor(page, MIAMI_71).getByLabel('Live odds')).toContainText('Pick YES');
    await expect(cards.first()).toHaveAttribute('aria-label', MIAMI_73.title);
    if (interaction === 'pointer') await target.hover();
    else { await target.focus(); await expect(target).toBeFocused(); }
    const before = await cards.evaluateAll(els => els.map(el => el.getAttribute('aria-label')));
    const position = await target.boundingBox();
    expect(position).not.toBeNull();
    const previousRequests = state.oddsRequests;
    state.rerank = true;
    await page.clock.fastForward(15_001);
    await expect.poll(() => state.oddsRequests).toBeGreaterThan(previousRequests);
    // Live data must still change while placement is held steady.
    await expect(cardFor(page, MIAMI_73).getByLabel('Live odds')).toContainText('55%');
    await expect(cardFor(page, MIAMI_71).getByLabel('Live odds')).toContainText('95%');
    expect(await cards.evaluateAll(els => els.map(el => el.getAttribute('aria-label')))).toEqual(before);
    const popupPromise = page.waitForEvent('popup');
    if (interaction === 'pointer') await page.mouse.click(position!.x + position!.width / 2, position!.y + position!.height / 2);
    else await page.keyboard.press('Enter');
    const popup = await popupPromise;
    await popup.waitForLoadState('domcontentloaded');
    assertDestination(popup.url(), MIAMI_73, 'no');
    await popup.close();
    await page.mouse.move(0, 0);
    await page.getByRole('button', { name: 'Weather research', exact: true }).focus();
    await expect(cards.first()).toHaveAttribute('aria-label', MIAMI_71.title);
    expect(state.writes).toEqual([]);
  });
}
