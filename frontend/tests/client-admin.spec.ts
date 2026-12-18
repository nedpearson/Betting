import { expect, test, type Page } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

const pending = {
  id: '00000000-0000-4000-8000-000000000001', username: 'cam', email: 'cam@example.test', role: 'client',
  status: 'pending', rateBps: 0, feeVersion: 1, acceptedVersion: null, acceptedAt: null,
  netCents: 0, peakCents: 0, commissionCents: 0, syncEnabled: false, marketEnabled: false,
};
const active = {
  ...pending, id: '00000000-0000-4000-8000-000000000002', username: 'jay', email: 'jay@example.test',
  status: 'active', rateBps: 1000, acceptedVersion: 1, acceptedAt: '2025-01-01T00:00:00Z',
  netCents: 10000, peakCents: 10000, commissionCents: 1000,
};
const owner = { ...active, id: '00000000-0000-4000-8000-000000000003', role: 'owner', username: 'admin', email: 'admin@example.test' };

async function setup(page: Page, baseURL: string) {
  const clients = [{ ...pending }, { ...active }];
  const entries = [{ reference: 'S-1', settledAt: '2025-01-02T03:04:05Z', rateBps: 1000, commissionCents: 1000, netCents: 10000 }];
  const changes: unknown[] = [];
  await page.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== new URL(baseURL).origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return req.method() === 'GET' ? route.continue() : route.abort();
    if (url.pathname !== '/api/members') return route.fulfill({ json: { markets: [], feeds: [], agents: [], opportunities: [] } });
    const op = url.searchParams.get('op');
    if (op === 'session') return route.fulfill({ json: { user: owner } });
    if (op === 'clients') return route.fulfill({ json: { clients } });
    if (req.method() !== 'POST') return route.abort();
    const payload = req.postDataJSON();
    const client = clients.find(c => c.id === payload.id);
    if (!client) return route.abort();
    if (op === 'ledger') return route.fulfill({ json: { ...client, entries: client.id === active.id ? entries : [] } });
    changes.push({ op, ...payload });
    if (op === 'manage') Object.assign(client, { status: payload.status, rateBps: payload.rateBps, feeVersion: payload.version + 1 });
    else if (op === 'settle') {
      entries.push({ ...payload, rateBps: client.rateBps, commissionCents: 0 });
      client.netCents += payload.netCents;
    } else if (op !== 'sendReset') return route.abort();
    return route.fulfill({ json: { success: true } });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Manage clients' }).click();
  await expect(page.getByRole('heading', { name: 'Client management' })).toBeVisible();
  return changes;
}

test('approval, reset, suspension and restoration require explicit owner actions', async ({ page, baseURL }) => {
  const changes = await setup(page, baseURL!);
  const button = (name: string | RegExp) => page.getByRole('button', { name });
  await page.getByLabel('Search clients').fill('CAM@');
  await expect(button(/jay@/)).toHaveCount(0);
  await button(/cam@/).click();
  const field = page.getByLabel('Commission rate (%)');
  await field.fill('100.001');
  await expect(button('Approve client')).toBeDisabled();
  await field.fill('12.34');
  await button('Approve client').click();
  await expect(page.getByRole('dialog')).toContainText('12.34%');
  expect(changes).toEqual([]);
  await button('Confirm change').click();
  await expect(button('Save rate')).toBeDisabled();
  await expect(button('Add settlement')).toHaveCount(0);
  await button('Send password reset').click();
  await expect(page.getByRole('dialog')).toContainText('cam@example.test');
  await button('Send reset email').click();
  await expect(page.getByText(/Password reset email requested/)).toBeVisible();
  await button('Suspend access').click();
  await button('Confirm change').click();
  await button('Restore access').click();
  await button('Confirm change').click();
  await expect(button('Save rate')).toBeDisabled();
  expect(changes).toEqual([
    { op: 'manage', id: pending.id, rateBps: 1234, status: 'active', version: 1 },
    { op: 'sendReset', id: pending.id },
    { op: 'manage', id: pending.id, rateBps: 1234, status: 'suspended', version: 2 },
    { op: 'manage', id: pending.id, rateBps: 1234, status: 'active', version: 3 },
  ]);
});

test('statement input checks chronology and cents, preserves losses and requires review', async ({ page, baseURL }) => {
  const changes = await setup(page, baseURL!);
  const button = (name: string | RegExp) => page.getByRole('button', { name });
  await page.getByLabel('Filter by status').selectOption('active');
  await expect(button(/cam@/)).toHaveCount(0);
  await button(/jay@/).click();
  await button('Add settlement').click();
  await page.getByLabel('Unique statement reference').fill('S-2');
  await page.getByLabel('Settlement time (UTC)').fill('2025-01-01T02:00');
  await page.getByLabel('Net profit or loss (USD)').fill('-35.06');
  await button('Review settlement').click();
  await expect(page.getByRole('alert')).toContainText('Use a settlement time');
  await page.getByLabel('Settlement time (UTC)').fill('2025-01-03T02:00');
  await page.getByLabel('Unique statement reference').fill('s-1');
  await button('Review settlement').click();
  await expect(page.getByRole('alert')).toContainText('already recorded');
  await page.getByLabel('Unique statement reference').fill('S-2');
  await button('Review settlement').click();
  await expect(page.getByRole('dialog')).toContainText('-$35.06');
  await expect(page.getByRole('dialog')).toContainText('Monthly commission $6.49');
  await expect(page.getByRole('dialog')).toContainText('Change to estimate -$3.51');
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  expect(changes).toEqual([]);
  await button('Review settlement').click();
  await button('Record settlement').click();
  await expect(page.getByText('$64.94', { exact: true })).toBeVisible();
  await expect(page.getByText('S-2', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(changes).toEqual([{ op: 'settle', id: active.id, version: 1, reference: 'S-2', settledAt: '2025-01-03T02:00:00.000Z', netCents: -3506 }]);
});

test('a rate change pauses new statements until accepted and keeps the historical rate', async ({ page, baseURL }) => {
  const changes = await setup(page, baseURL!);
  const button = (name: string | RegExp) => page.getByRole('button', { name });
  await button(/jay@/).click();
  await expect(button('Add settlement')).toBeVisible();
  await page.getByLabel('Commission rate (%)').fill('7.05');
  await button('Save rate').click();
  await expect(page.getByRole('dialog')).toContainText('Record any outstanding settlements first');
  await button('Confirm change').click();
  await expect(page.getByText(/Entries require an active client/)).toBeVisible();
  await expect(button('Add settlement')).toHaveCount(0);
  await expect(page.getByRole('listitem').filter({ hasText: 'S-1' })).toContainText('10%');
  expect(changes).toEqual([{ op: 'manage', id: active.id, rateBps: 705, status: 'active', version: 1 }]);
});

test('settling this month locks the rate and reduces the estimate on a loss', async ({page,baseURL})=>{
  await page.clock.setFixedTime(new Date('2025-01-10T00:00:00Z'));
  await setup(page,baseURL!);
  const button=(name:string|RegExp)=>page.getByRole('button',{name});
  await button(/jay@/).click();
  await expect(page.getByLabel('Commission rate (%)')).toBeDisabled();
  await expect(page.getByText(/Rate locked for this UTC month/)).toBeVisible();
  await expect(button('Suspend access')).toBeEnabled();
  await button('Add settlement').click();
  await page.getByLabel('Unique statement reference').fill('S-2');
  await page.getByLabel('Settlement time (UTC)').fill('2025-01-08T02:00');
  await page.getByLabel('Net profit or loss (USD)').fill('-100.00');
  await button('Review settlement').click();
  await expect(page.getByRole('dialog')).toContainText('Monthly commission $0.00');
  await expect(page.getByRole('dialog')).toContainText('Change to estimate -$10.00');
});
