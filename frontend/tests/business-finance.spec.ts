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

test('finance filters by UTC and client, carries prior losses and exports just the selected rows', async ({ page, baseURL }) => {
  const report = await setup(page, baseURL!, statements);
  await expect(report.locator('dd')).toHaveText(['$4.00', '$30.01', '2', '3']);
  const months = report.getByRole('region', { name: 'Monthly commission' });
  await expect(months.getByRole('listitem')).toHaveCount(2);
  await expect(months.getByRole('listitem').first()).toContainText('Feb 2025');
  await expect(months.getByRole('listitem').last()).toContainText('-$35.00');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  const download = report.getByRole('button', { name: 'Export CSV' });
  await report.getByLabel('From', { exact: true }).fill('2025-02-01');
  await report.getByLabel('Through', { exact: true }).fill('2025-01-31');
  await expect(report.getByRole('alert')).toBeVisible();
  await expect(download).toBeDisabled();
  await report.getByLabel('Through', { exact: true }).fill('2025-02-01');
  await expect(report.locator('dd')).toHaveText(['$4.00', '$65.01', '2', '2']);
  await report.getByRole('combobox').selectOption(cam.id);
  await expect(report.locator('dd')).toHaveText(['$0.00', '$25.01', '1', '1']);
  const event = page.waitForEvent('download');
  await download.click();
  const csv = await readFile(await (await event).path(), 'utf8');
  expect(csv.split('\r\n')).toEqual([
    expect.stringContaining('Estimated commission (USD)'),
    '"cam","c-2","2025-02-01T00:00:00.000Z",25.01,15.00,0.00',
  ]);
  await report.getByRole('button', { name: 'Clear filters' }).click();
  await expect(report.locator('dd')).toHaveText(['$4.00', '$30.01', '2', '3']);
  await report.getByRole('button', { name: /cam/ }).click();
  await expect(page.getByRole('heading', { name: 'Client account' })).toBeVisible();
  await expect(page.getByText('c-1', { exact: true })).toBeVisible();
});

test('finance distinguishes an empty ledger from a failed request', async ({ page, baseURL }) => {
  const report = await setup(page, baseURL!, []);
  await expect(report.getByRole('heading', { name: 'No settlements recorded yet' })).toBeVisible();
  await expect(report.getByRole('button', { name: 'Export CSV' })).toBeDisabled();
  await setup(page, baseURL!, null);
  await expect(page.getByText(/Could not load financial records/)).toBeVisible();
  await expect(page.getByText('No settlements recorded yet')).toHaveCount(0);
});
