import { isOwnerSession, ownerSession } from './private-owner-fixture';
import { test, expect, type Page } from '@playwright/test';
import { seedPrivateWatchlist } from './private-owner-fixture';

// Voice commands are exercised with a scripted SpeechRecognition stand-in, so the
// test needs no microphone and contacts no financial API.
test.use({ serviceWorkers: 'block' });

const markets = [
  { ticker: 'KXHIGHCHI-FIXTURE', title: 'Fixture Chicago high temperature', category: 'Climate and Weather', status: 'active',
    yes_bid: '0.40', yes_ask: '0.44', no_ask: '0.60', close_time: '2099-12-14T18:30:00Z', is_stale: false },
  { ticker: 'FIXTURE-GENERAL', title: 'Fixture general contract', category: 'General', status: 'active',
    yes_bid: '0.20', yes_ask: '0.24', no_ask: '0.80', close_time: '2099-12-15T18:30:00Z', is_stale: false },
];

async function setup(page: Page) {
  const writes: string[] = [];
  await seedPrivateWatchlist(page);
  await page.addInitScript(() => {
    class FakeRecognition {
      lang = ''; continuous = false; interimResults = false; maxAlternatives = 1;
      onresult: ((e: any) => void) | null = null; onerror: ((e: any) => void) | null = null; onend: (() => void) | null = null;
      start() { (window as any).__voice = this; }
      stop() { this.onend?.(); }
      abort() { this.onend?.(); }
    }
    (window as any).SpeechRecognition = FakeRecognition;
    (window as any).webkitSpeechRecognition = FakeRecognition;
    (window as any).__say = (text: string, isFinal = true) => {
      const alt = [{ transcript: text }];
      const result = Object.assign(alt, { isFinal });
      (window as any).__voice?.onresult?.({ results: [result] });
    };
  });
  await page.route('**/api/**', async route => {
    if (isOwnerSession(route)) return route.fulfill({json:ownerSession});
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() !== 'GET') { writes.push(req.method() + ' ' + url.pathname); return route.fulfill({ status: 403, json: { error: 'Test blocks writes' } }); }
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

async function say(page: Page, text: string, isFinal = true) {
  await page.getByRole('button', { name: /Voice command/ }).click();
  await page.evaluate(([t, f]) => (window as any).__say(t, f), [text, isFinal] as const);
}

test('voice navigates instantly on an interim result and never writes', async ({ page }) => {
  const writes = await setup(page);
  await page.goto('/');
  await expect(page.getByRole('region', { name: 'Find bets', exact: true })).toBeVisible();
  await say(page, 'go to saved', false);
  await expect(page.getByRole('region', { name: 'Saved bets', exact: true })).toBeVisible();
  expect(writes).toEqual([]);
});

test('voice search filters Find bets by city', async ({ page }) => {
  await setup(page);
  await page.goto('/');
  const overview = page.getByRole('region', { name: 'Find bets', exact: true });
  await expect(overview.getByRole('heading', { name: 'Fixture general contract' })).toBeVisible();
  // Speech arrives word by word: the interim "weather" must not jump to Weather research.
  await say(page, 'weather', false);
  await page.evaluate(() => (window as any).__say('weather in', false));
  await page.evaluate(() => (window as any).__say('weather in Chicago', true));
  await expect(overview.getByPlaceholder('Search a city, team or market')).toHaveValue('chicago');
  await expect(overview.getByRole('heading', { name: 'Fixture Chicago high temperature' })).toBeVisible();
  await expect(overview.getByRole('heading', { name: 'Fixture general contract' })).toHaveCount(0);
});

test('voice refuses trading phrases', async ({ page }) => {
  const writes = await setup(page);
  await page.goto('/');
  await say(page, 'buy yes on Chicago for 20 dollars');
  await expect(page.getByText(/never places or changes them/)).toBeVisible();
  expect(writes).toEqual([]);
});

test('V key starts listening outside text fields only', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Keyboard shortcut is a desktop affordance.');
  await setup(page);
  await page.goto('/');
  await expect(page.getByRole('button', { name: /Voice command/ })).toBeVisible();
  await page.keyboard.press('v');
  await expect(page.getByRole('button', { name: 'Stop voice command' })).toBeVisible();
  await page.keyboard.press('v');
  await page.getByPlaceholder('Search a city, team or market').click();
  await page.keyboard.press('v');
  await expect(page.getByRole('button', { name: 'Stop voice command' })).toHaveCount(0);
});
