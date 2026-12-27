import { expect, type Page } from '@playwright/test';
import { privateOwnerFixture } from './private-owner-fixture';

export const asOf = '2026-12-26T17:45:00Z';
const quote = {
  status: 'active', is_stale: false, fetched_at: asOf,
  yes_bid: '0.64', yes_ask: '0.65', no_bid: '0.35', no_ask: '0.36',
  yes_bid_size: '80', yes_ask_size: '80', close_time: '2026-12-26T18:00:00Z',
};
// Exercise series-only and duration-only identification independently. The
// longer contract has the same time remaining but must stay in the catalog.
export const short = {
  ...quote, ticker: 'KXBTC15M-26DEC261300-00', event_ticker: 'KXBTC15M-26DEC261300',
  title: 'Short Bitcoin window', category: 'Crypto', rules_primary: 'Fixture exchange settlement rule.',
};
export const durationOnly = {
  ...quote, ticker: 'KXOTHER-TEST-00', event_ticker: 'KXOTHER-TEST', open_time: asOf,
  title: 'Short unmarked window', category: 'Other',
};
export const longer = {
  ...quote, ticker: 'KXBTC-26DEC2613-B45350', event_ticker: 'KXBTC-26DEC2613',
  open_time: '2026-12-26T16:00:00Z', title: 'Longer Bitcoin window', category: 'Crypto',
};
export const daily = {
  ...quote, ticker: 'KXHIGHCHI-26DEC26-B43.5', event_ticker: 'KXHIGHCHI-26DEC26',
  open_time: '2026-12-25T15:00:00Z', close_time: '2026-12-27T05:59:00Z',
  title: 'Chicago daily high', category: 'Weather', yes_sub_title: '43° to 44°',
};

export async function setupBoard(page: Page, saved: string[] = []) {
  await privateOwnerFixture(page, saved);
  await page.clock.install({ time: new Date(asOf) });
  const calls = { forbidden: [] as string[], weather: [] as string[], catalog: [] as string[], reads: 0 };
  page.on('request', request => {
    const { pathname, searchParams } = new URL(request.url());
    if (!pathname.startsWith('/api/')) return;
    const view = searchParams.get('view');
    if (request.method() !== 'GET' || view === 'quarter' || view === 'astra' || view === 'matched')
      calls.forbidden.push(request.method() + ' ' + request.url());
    if (view === 'weather_odds') calls.weather.push(searchParams.get('ticker') || '');
    if (view === 'catalog' || view === 'contracts') calls.catalog.push(view);
  });
  const feed = { markets: [short, durationOnly, longer, daily] };
  const candidates = [short, durationOnly].map(({ ticker }) => ({
    ticker, model: 'crypto_diffusion_v1_no_research', category: 'CANDIDATE', action: 'BUY_NO',
    validation: { status: 'validated' }, estimated_probability: '0.90', conservative_probability: '0.86',
    entry_price: '0.36', max_entry_price: '0.36', conservative_edge: '0.475', evidence_summary: 'Old short-window prediction',
  }));
  await page.route('**/api/opportunities**', route => route.fulfill({ json: { opportunities: candidates, likelyWinners: candidates } }));
  await page.route('**/api/markets**', route => {
    const view = new URL(route.request().url()).searchParams.get('view');
    if (view) return route.fulfill({ status: 503, json: { error: 'Fixture feed unavailable' } });
    calls.reads++;
    return route.fulfill({ json: feed });
  });
  await page.goto('/');
  const board = page.getByRole('region', { name: 'Find bets', exact: true });
  const weather = board.getByRole('article', { name: daily.title, exact: true });
  await expect(weather).toBeVisible();
  return { board, weather, calls, feed };
}

export async function expectNoShortPredictions(page: Page) {
  // Count hidden elements too so a mounted poller cannot just be collapsed.
  const retired = ['15-minute highlights', '15-minute research forecast', '15-minute review',
    '15 minute series', 'Favorite price and history', 'Shared market risk'];
  await expect(page.locator(retired.map(name => '[aria-label="' + name + '"]').join(', '))).toHaveCount(0);
  await expect(page.getByText(/Watch recurring markets|More 15-minute markets|15-minute picks get priority|Old short-window prediction/)).toHaveCount(0);
}
