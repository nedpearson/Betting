import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { ownerSession } from './private-owner-fixture';

test.use({ serviceWorkers: 'block' });

const cam = {
  id: '00000000-0000-4000-8000-000000000001', username: 'cam', email: 'cam@example.test', role: 'client',
  status: 'active', rateBps: 1500, feeVersion: 2, acceptedVersion: 2, acceptedAt: '2025-01-28T00:00:00Z',
  netCents: -999, peakCents: 0, commissionCents: 0, syncEnabled: false, marketEnabled: false,
};
const jay = {
  ...cam, id: '00000000-0000-4000-8000-000000000002', username: 'jay', email: 'jay@example.test',
  rateBps: 1000, netCents: 4000, peakCents: 4000, commissionCents: 400,
};
const statements = [
  { clientId: cam.id, reference: 'c-1', settledAt: '2025-01-27T00:00:00Z', rateBps: 1000, netCents: -3500, commissionCents: 0 },
  { clientId: cam.id, reference: 'c-2', settledAt: '2025-01-31T19:00:00-05:00', rateBps: 1500, netCents: 2501, commissionCents: 0 },
  { clientId: jay.id, reference: 'j-1', settledAt: '2025-02-01T23:59:59Z', rateBps: 1000, netCents: 4000, commissionCents: 400 },
];

async function setup(page: Page, baseURL: string, entries: typeof statements | null) {
  await page.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== new URL(baseURL).origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    const op = url.searchParams.get('op');
    if (request.method() !== 'GET' && op !== 'ledger') return route.abort();
    if (url.pathname !== '/api/members') return route.fulfill({ json: { markets: [], feeds: [], agents: [], opportunities: [] } });
    if (op === 'session') return route.fulfill({ json: ownerSession });
    if (op === 'clients') return route.fulfill({ json: { clients: [cam, jay] } });
    if (op === 'invitations') return route.fulfill({ json: { invitations: [] } });
    if (op === 'tickets') return route.fulfill({ json: { tickets: [] } });
    if (op === 'finance') return entries
      ? route.fulfill({ json: { entries } }) : route.fulfill({ status: 503, json: { error: 'Unavailable' } });
    if (op === 'ledger' && request.postDataJSON().id === cam.id)
      return route.fulfill({ json: { ...cam, entries: statements.filter(r => r.clientId === cam.id) } });
    return route.abort();
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Manage clients' }).click();
  await page.getByRole('button', { name: 'Finances' }).click();
  return page.getByRole('region', { name: 'Financial dashboard' });
}

test('finance filters by whole UTC month and client, carries prior losses and exports just the selected rows', async ({ page, baseURL }) => {
  const report = await setup(page, baseURL!, statements);
  await expect(report.locator('dd')).toHaveText(['$4.00', '$30.01', '2', '3']);
  const months = report.getByRole('region', { name: 'Monthly commission' });
  await expect(months.getByRole('listitem')).toHaveCount(2);
  await expect(months.getByRole('listitem').first()).toContainText('Feb 2025');
  await expect(months.getByRole('listitem').last()).toContainText('-$35.00');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  const download = report.getByRole('button', { name: 'Export CSV' });
  await report.getByRole('combobox', { name: 'From month' }).selectOption('2025-02');
  await report.getByRole('combobox', { name: 'Through month' }).selectOption('2025-01');
  await expect(report.getByRole('alert')).toBeVisible();
  await expect(download).toBeDisabled();
  await report.getByRole('combobox', { name: 'Through month' }).selectOption('2025-02');
  await expect(report.locator('dd')).toHaveText(['$4.00', '$65.01', '2', '2']);
  await months.locator('summary').click();
  await expect(months.getByText('Net $25.01 · 15% rate')).toBeVisible();
  await expect(months.getByText('Net $40.00 · 10% rate')).toBeVisible();
  await report.getByRole('combobox', { name: 'Client' }).selectOption(cam.id);
  await expect(report.locator('dd')).toHaveText(['$0.00', '$25.01', '1', '1']);
  const event = page.waitForEvent('download');
  await download.click();
  const csv = await readFile(await (await event).path(), 'utf8');
  expect(csv.split('\r\n')).toEqual([
    expect.stringContaining('Signed change in estimated commission (USD)'),
    '"cam","c-2","2025-02-01T00:00:00.000Z","2025-02",Past month,25.01,15.00,0.00',
  ]);
  await report.getByRole('button', { name: 'Clear filters' }).click();
  await expect(report.locator('dd')).toHaveText(['$4.00', '$30.01', '2', '3']);
  await report.getByRole('button', { name: /cam/ }).click();
  await expect(page.getByRole('heading', { name: 'Client account' })).toBeVisible();
  await expect(page.getByText('c-1', { exact: true })).toBeVisible();
});

test('a same-month loss reverses the estimate without reducing prior months or another client', async ({ page, baseURL }) => {
  await page.clock.setFixedTime(new Date('2025-03-29T12:00:00Z'));
  const report = await setup(page, baseURL!, [
    { clientId: jay.id, reference: 'prior', settledAt: '2025-02-28T23:59:59Z', rateBps: 1000, netCents: 4000, commissionCents: 400 },
    { clientId: jay.id, reference: 'profit', settledAt: '2025-03-01T00:00:00Z', rateBps: 1000, netCents: 10000, commissionCents: 1000 },
    { clientId: jay.id, reference: 'loss', settledAt: '2025-03-28T00:00:00Z', rateBps: 1000, netCents: -10000, commissionCents: -1000 },
    { clientId: cam.id, reference: 'other', settledAt: '2025-03-26T12:00:00Z', rateBps: 1500, netCents: 2000, commissionCents: 300 },
  ]);
  await expect(report.locator('dd')).toHaveText(['$7.00', '$60.00', '2', '4']);
  await report.getByRole('combobox', { name: 'Client' }).selectOption(jay.id);
  await expect(report.locator('dd')).toHaveText(['$4.00', '$40.00', '1', '3']);
  await report.getByRole('combobox', { name: 'From month' }).selectOption('2025-03');
  await expect(report.locator('dd')).toHaveText(['$0.00', '$0.00', '1', '2']);
  const summary = report.locator('summary');
  await expect(summary).toContainText('Provisional');
  await expect(summary).toContainText('$0.00');
  await summary.click();
  await expect(report.getByText('Net $0.00 · 10% rate')).toBeVisible();
  const event = page.waitForEvent('download');
  await report.getByRole('button', { name: 'Export CSV' }).click();
  const csv = await readFile(await (await event).path(), 'utf8');
  expect(csv.split('\r\n')).toEqual([
    expect.stringContaining('Monthly rate (%)'),
    '"jay","profit","2025-03-01T00:00:00.000Z","2025-03",Provisional,100.00,10.00,10.00',
    '"jay","loss","2025-03-28T00:00:00.000Z","2025-03",Provisional,-100.00,10.00,-10.00',
  ]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('finance distinguishes an empty ledger from a failed request', async ({ page, baseURL }) => {
  const report = await setup(page, baseURL!, []);
  await expect(report.getByRole('heading', { name: 'No settlements recorded yet' })).toBeVisible();
  await expect(report.getByRole('button', { name: 'Export CSV' })).toBeDisabled();
  await setup(page, baseURL!, null);
  await expect(page.getByText(/Could not load financial records/)).toBeVisible();
  await expect(page.getByText('No settlements recorded yet')).toHaveCount(0);
});
