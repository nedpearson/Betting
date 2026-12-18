import { expect, test } from '@playwright/test';
import seed from '../src/forwardSummary.json' with { type: 'json' };
import { openMoreSection } from './navigation';
import { privateOwnerFixture } from './private-owner-fixture';

const url = 'https://raw.githubusercontent.com/nedpearson/Betting/research-results/forward/summary.json';
const empty = { recorded: 0, settled: 0, pending: 0, missed: 0, scores: null };
const pending = { ...empty, recorded: 1, pending: 1, missed: 2 };
const model = {
  accuracy: 0.5, brier: 0.22, logLoss: 0.58,
  paper: { trades: 1, supported: 1, observed: 1, wins: 1, net: 0.61, netWithHalfCentSlippage: 0.605 },
};
const scores = { prior: model, raw: model, blend: model, priorBlend: model, market: { ...model, paper: null } };
const settled = { ...empty, recorded: 2, settled: 2, scores };
const updated = new Date(Math.max(Date.parse(seed.updated), Date.parse(seed.end)) + 60000).toISOString();
const base = { version: 1, start: seed.start, end: seed.end, updated };
const headers = { 'access-control-allow-origin': '*' };

test.use({ serviceWorkers: 'block' });
test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date(updated));
});

test('forward test shows pending and missed slots, then settled scores with slippage, separately from replay', async ({ page, isMobile }) => {
  const state = await privateOwnerFixture(page);
  let requestCount = 0;
  await page.route(url, async route => {
    const req = route.request();
    expect(req.method()).toBe('GET');
    expect(req.postData()).toBeNull();
    const sent = await req.allHeaders();
    expect(sent.referer).toBeUndefined();
    expect(sent.cookie).toBeUndefined();
    expect(sent.authorization).toBeUndefined();
    const json = ++requestCount === 1 ? { ...base, btc: pending, weather: empty }
      : { ...base, btc: settled, weather: { ...settled, scores: { ...scores, rolling: model } } };
    await route.fulfill({ headers, json });
  });
  await page.goto('/');
  expect(requestCount).toBe(0);
  await openMoreSection(page, isMobile, 'Model accuracy');
  const card = page.getByRole('region', { name: '30-day forward test' });
  await expect(card.getByRole('status')).toContainText('GitHub summary');
  await expect(card.locator('dd')).toHaveText(['1', '1', '0', '2']);
  await expect(card.getByText(/Awaiting settlement/)).toBeVisible();
  await expect(card.getByRole('table')).toHaveCount(0);
  await card.getByRole('button', { name: 'Weather', exact: true }).click();
  await expect(card.getByText(/No forecasts recorded/)).toBeVisible();
  await expect(card.locator('dd')).toHaveText(['0', '0', '0', '0']);
  await card.getByRole('button', { name: 'Refresh results' }).click();
  const row = card.getByRole('row').filter({ hasText: 'Rolling adjustment' });
  await expect(row).toContainText('Book support 1/1');
  await expect(row.getByRole('cell')).toHaveText(['50.0%', '0.2200', '1 / 1', '$0.605']);
  await expect(card.getByText(/Net includes fees and 0.5¢ slippage/)).toBeVisible();
  await card.getByRole('button', { name: 'Bitcoin', exact: true }).click();
  await expect(row).toHaveCount(0);
  await expect(card.getByRole('rowheader')).toHaveCount(5);
  await expect(card.getByRole('row').filter({ hasText: 'Market midpoint' }).getByRole('cell').last()).toHaveText('—');
  await expect(page.getByRole('region', { name: 'Historical model comparison' })).toBeVisible();
  expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(state.requests.every(r => r.method === 'GET')).toBe(true);
  expect(requestCount).toBe(2);
});

test('bad summaries and network failures revert to the dated bundle', async ({ page, isMobile }) => {
  await privateOwnerFixture(page);
  const sample = { ...base, btc: settled, weather: empty };
  const examples = [
    { ...sample, btc: { ...settled, pending: 99 } },
    { ...sample, updated: '2026-02-31T13:00:00.000Z' },
    { ...sample, btc: { ...settled, scores: { ...scores, raw: { ...model, brier: -1 } } } },
    { ...sample, btc: { ...settled, scores: { ...scores, raw: { ...model, paper: { ...model.paper, wins: 2 } } } } },
    { ...sample, btc: { ...settled, scores: { ...scores, raw: { ...model, paper: { ...model.paper, supported: 2 } } } } },
    { ...sample, weather: settled }, // missing rolling model
    null,
  ];
  let requestCount = 0;
  await page.route(url, route => {
    const json = examples[requestCount++];
    return json ? route.fulfill({ headers, json }) : route.abort();
  });
  await page.goto('/');
  await openMoreSection(page, isMobile, 'Model accuracy');
  const card = page.getByRole('region', { name: '30-day forward test' });
  for (let i = 0; i < examples.length; i++) {
    if (i) await card.getByRole('button', { name: 'Refresh results' }).click();
    await expect.poll(() => requestCount).toBe(i + 1);
    await expect(card.getByRole('status')).toContainText('GitHub update unavailable. Bundled snapshot');
    await expect(card.locator('time')).toHaveAttribute('datetime', seed.updated);
    await expect(card.locator('dd')).toHaveText([seed.btc.recorded, seed.btc.pending, seed.btc.settled, seed.btc.missed].map(String));
  }
});
