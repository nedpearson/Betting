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

test('winner comparison uses matched trades, reports cities and rejects inconsistent financial totals', async ({ page, isMobile }) => {
  const state = await privateOwnerFixture(page);
  const launch = seed.comparison.start;
  const date = new Date(Date.parse(seed.updated) + 60_000).toISOString();
  const matched = (wins: number, yesTrades: number, curve: number[], maxDrawdown: number) => {
    const trades = yesTrades + wins;
    const profit = curve[1], outlay = wins - profit;
    const side = {
      ...model, accuracy: wins / trades,
      paper: { trades, wins, yesTrades, noTrades: wins, observed: 0, supported: 0,
        net: profit + trades * 0.005, netWithHalfCentSlippage: profit,
        outlay, winRate: wins / trades, roi: profit / outlay, maxDrawdown, curve },
    };
    return { ...empty, recorded: trades, settled: trades, scores: { prior: side, raw: side, winner: side } };
  };
  const sample = {
    ...base, updated: date,
    btc: { ...settled, recorded: 1, settled: 1 },
    weather: { ...settled, recorded: 1, settled: 1, scores: { ...scores, rolling: model } },
    comparison: {
      start: launch, btc: matched(0, 1, [-0.335, -0.335], 0.335),
      weather: matched(1, 0, [0, 0.565], 0),
      combined: matched(1, 1, [-0.335, 0.230], 0.335),
      cities: { nyc: empty, mia: empty, chi: matched(1, 0, [0, 0.565], 0), lax: empty },
    },
  };
  const invalid = structuredClone(sample);
  invalid.comparison.combined.scores.winner.paper.roi = 2;
  const wrongCity = structuredClone(sample);
  wrongCity.comparison.cities.chi = sample.comparison.btc;
  const snapshots = [seed, sample, invalid, wrongCity];
  let n = 0;
  await page.route(url, route => route.fulfill({ headers, json: snapshots[n++] }));
  await page.goto('/');
  await openMoreSection(page, isMobile, 'Model accuracy');
  const card = page.getByRole('region', { name: '30-day forward test' });
  const panel = card.getByRole('region', { name: 'Profit comparison' });
  const table = panel.getByRole('table', { name: 'Paper strategy metrics' });
  const metric = (name: string) => table.getByRole('row').filter({ hasText: name }).getByRole('cell').last();
  const refresh = card.getByRole('button', { name: 'Refresh results' });
  await expect(card.getByRole('status')).toContainText('GitHub summary');
  await expect(table.getByRole('columnheader')).toHaveText(['Metric', 'Current', 'Revised', 'Winner + value']);
  await expect(metric('Cumulative profit')).toHaveText('-$1.66');
  await refresh.click();
  await expect(metric('Cumulative profit')).toHaveText('$0.23');
  await expect(metric('Win rate')).toHaveText('50.0%');
  await expect(metric('Max drawdown')).toHaveText('$0.335');
  await expect(metric('ROI')).toHaveText('29.9%');
  await expect(panel.getByRole('img', { name: 'Cumulative paper profit' })).toBeVisible();
  await panel.getByRole('button', { name: 'Bitcoin' }).click();
  await expect(metric('Cumulative profit')).toHaveText('-$0.335');
  await panel.getByRole('button', { name: 'Weather' }).click();
  await expect(metric('YES / NO')).toHaveText('0 / 1');
  const cities = panel.getByRole('table', { name: 'Weather profit by city' });
  await expect(cities.getByRole('rowheader')).toHaveCount(4);
  await expect(cities.getByRole('row').filter({ hasText: 'Chicago' }).getByRole('cell').last()).toContainText('$0.565');
  await expect(cities.getByRole('row').filter({ hasText: 'Miami' }).getByRole('cell').last()).toHaveText('—');
  expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  for (const count of [3, 4]) {
    await refresh.click();
    await expect.poll(() => n).toBe(count);
    await expect(card.getByRole('status')).toContainText('GitHub update unavailable. Bundled snapshot');
    // The user is still on the Weather tab when fallback data loads.
    await expect(metric('Cumulative profit')).toHaveText('-$1.355');
  }
  expect(state.requests.every(r => r.method === 'GET')).toBe(true);
});

test('owner can audit public weather results without promoting a winner or sending account data',async ({page})=>{
  await privateOwnerFixture(page);
  let calls=0;
  await page.route(url,async route=>{
    const req=route.request(), sent=await req.allHeaders();
    expect(req.method()).toBe('GET');
    expect(sent.referer || sent.cookie || sent.authorization).toBeUndefined();
    await route.fulfill({headers,json:++calls===1 ? seed : {...seed,weather:{...seed.weather,settled:-1}}});
  });
  await page.goto('/');
  const board=page.getByRole('region',{name:'Weather picks'});
  const button=board.getByRole('button',{name:'Check paper results'});
  await expect(button).toBeVisible();
  expect(calls).toBe(0);
  await button.click();
  await expect(board).toContainText('8 settled forecasts');
  await expect(board).toContainText('0 of 5 models beat');
  await expect(board).toContainText('5 of 5 strategies with trades lost');
  await expect(board).toContainText('Winner + value');
  await expect(board).toContainText('PASS · Research only');
  await button.click();
  await expect(board).toContainText('Verified paper results unavailable');
  await expect(board).not.toContainText('Winner + value');
  await expect(board).toContainText('PASS · Research only');
});
