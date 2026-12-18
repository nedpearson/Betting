import { expect, test } from '@playwright/test';
import seed from '../src/forwardSummary.json' with { type: 'json' };
import { openMoreSection } from './navigation';
import { privateOwnerFixture } from './private-owner-fixture';

const headers = { 'access-control-allow-origin': '*' };
const source = 'https://raw.githubusercontent.com/nedpearson/Betting/paper-reports/forward/daily.jsonl';
const empty = { recorded: 0, pending: 0, settled: 0, missed: 0, scores: null };
const waiting = { ...empty, recorded: 1, pending: 1 };
const skipped = {
  accuracy: 1, brier: 0.1, logLoss: 0.3,
  paper: { trades: 0, wins: 0, observed: 0, supported: 0, net: 0, netWithHalfCentSlippage: 0 },
};
const win = { ...skipped, paper: { ...skipped.paper, trades: 1, wins: 1, net: 0.32, netWithHalfCentSlippage: 0.315 } };
const loss = { ...skipped, paper: { ...skipped.paper, trades: 1, net: -0.33, netWithHalfCentSlippage: -0.335 } };
const settled = { ...empty, settled: 1, scores: { prior: loss, raw: skipped, winner: win } };
const at = (i: number) => new Date(Date.parse(seed.comparison.start) + 86400000 * i).toISOString();
const first = { version: 1, day: 1, start: at(0), end: at(1), daily: { btc: waiting, weather: waiting } };
const second = { version: 1, day: 2, start: at(1), end: at(2), daily: { btc: settled, weather: settled } };

test.use({ serviceWorkers: 'block' });

test('daily results open on demand, handle late settlements and reject broken totals', async ({ page, isMobile }) => {
  await page.clock.setFixedTime(new Date(at(3)));
  const state = await privateOwnerFixture(page);
  await page.route('https://raw.githubusercontent.com/nedpearson/Betting/research-results/forward/summary.json',
    route => route.fulfill({ headers, json: seed }));
  const journal = JSON.stringify(first) + '\n' + JSON.stringify(second) + '\n';
  const responses = ['', journal, journal.replace('"wins":1', '"wins":2'), journal.slice(0, -1)];
  let requests = 0, step = 0;
  await page.route(source, async route => {
    const req = route.request();
    expect(req.method()).toBe('GET');
    expect(req.postData()).toBeNull();
    const sent = await req.allHeaders();
    for (const key of ['cookie', 'referer', 'authorization']) expect(sent[key]).toBeUndefined();
    requests++;
    await route.fulfill({ headers, body: responses[step] });
  });
  await page.goto('/');
  await openMoreSection(page, isMobile, 'Model accuracy');
  const view = page.getByRole('region', { name: '30-day forward test' });
  await expect(view.getByText(/GitHub summary/)).toBeVisible();
  expect(requests).toBe(0);
  await view.getByRole('button', { name: 'Daily paper test results' }).click();
  await expect(view.getByText(/first report covers the day ending Dec 18, 8:55 PM/)).toBeVisible();
  const refresh = view.getByRole('button', { name: 'Refresh results' });
  step = 1;
  await refresh.click();
  const day = view.getByRole('combobox', { name: 'Day ending' });
  await expect(day).toHaveValue(at(2));
  for (const market of ['Bitcoin', 'Weather']) {
    const table = view.getByRole('table', { name: market + ' daily results' });
    await expect(table.getByRole('row').filter({ hasText: 'Winner + value' })).toContainText('$0.315');
    await expect(table.getByRole('row').filter({ hasText: 'Current' })).toContainText('-$0.335');
    await expect(table.getByRole('row').filter({ hasText: 'Revised' })).toContainText('No trades');
  }
  expect(await view.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await day.selectOption(at(1));
  await expect(view.getByText(/No settlements recorded this day/)).toHaveCount(2);
  for (step = 2; step < responses.length; step++) {
    const previous = requests;
    await refresh.click();
    await expect.poll(() => requests).toBeGreaterThan(previous);
    await expect(view.getByText(/Daily results unavailable/)).toBeVisible();
    await expect(day).toHaveCount(0);
  }
  step = 1;
  await page.goto('/?tab=calibration&panel=daily');
  await expect(day).toHaveValue(at(2));
  await expect(view.getByRole('button', { name: 'Daily paper test results' })).toBeInViewport();
  expect(state.requests.every(r => r.method === 'GET')).toBe(true);
});
