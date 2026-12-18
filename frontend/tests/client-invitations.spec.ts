import { expect, test, type Page } from '@playwright/test';
import type { Invitation } from '../src/membership';

test.use({ serviceWorkers: 'block' });

const owner = {
  id: '00000000-0000-4000-8000-000000000001', username: 'admin', email: 'admin@example.test', role: 'owner',
  status: 'active', rateBps: 0, feeVersion: 1, acceptedVersion: null, acceptedAt: null,
  netCents: 0, peakCents: 0, commissionCents: 0, syncEnabled: false, marketEnabled: false,
};
const client = {
  ...owner, id: '00000000-0000-4000-8000-000000000002', username: 'lee', email: 'lee@example.test',
  role: 'client', status: 'pending',
};
const example: Invitation = {
  id: '00000000-0000-4000-8000-000000000003', email: 'cam@example.test', name: 'Cam', rateBps: 1234,
  createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 7 * 86400000).toISOString(),
  status: 'invited', clientId: null,
};

async function setup(page: Page, baseURL: string, invitations: Invitation[] = []) {
  const changes: unknown[] = [];
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (text: string) => { document.documentElement.dataset.copied = text; } },
    });
  });
  await page.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== new URL(baseURL).origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return req.method() === 'GET' ? route.continue() : route.abort();
    if (url.pathname !== '/api/members') return route.fulfill({ json: { markets: [], feeds: [], agents: [], opportunities: [] } });
    const op = url.searchParams.get('op');
    if (op === 'session') return route.fulfill({ json: { user: owner } });
    if (op === 'clients') return route.fulfill({ json: { clients: invitations.some(row => row.clientId) ? [client] : [] } });
    if (op === 'invitations') return route.fulfill({ json: { invitations } });
    if (op === 'tickets') return route.fulfill({ json: { tickets: [] } });
    if (op === 'ledger') return route.fulfill({ json: { ...client, entries: [] } });
    if (req.method() !== 'POST') return route.abort();
    const payload = req.postDataJSON();
    changes.push({ op, ...payload });
    if (op === 'invite') {
      if (invitations.some(row => row.email === payload.email && row.status === 'invited')) {
        return route.fulfill({ status: 409, json: { error: 'An invitation already exists.' } });
      }
      invitations.unshift({ ...example, ...payload });
    } else if (op === 'revokeInvite') {
      invitations.find(row => row.id === payload.id)!.status = 'revoked';
    } else if (op !== 'resendVerification') return route.abort();
    return route.fulfill({ json: { success: true } });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Manage clients' }).click();
  return changes;
}

test('add a client from an empty directory, share privately and revoke only after confirmation', async ({ page, baseURL }) => {
  const changes = await setup(page, baseURL!);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Add client').click();
  await expect(page.getByText(/Enter 0 for free access/)).toContainText('first recorded settlement locks that month’s rate');
  await page.getByLabel('Client email').fill('Cam@Example.test');
  await page.getByLabel('Name (optional)').fill('Cam');
  await page.getByLabel('Commission rate (%)').fill('12.345');
  await button('Create invitation').click();
  await expect(page.getByRole('alert')).toContainText('two decimal places');
  expect(changes).toEqual([]);
  await page.getByLabel('Commission rate (%)').fill('12.34');
  await button('Create invitation').click();
  await expect(page.getByText(/No email has been sent/)).toBeVisible();
  await expect(button('Revoke invitation')).toBeVisible();
  const draft = new URL((await page.getByRole('link', { name: 'Draft email' }).getAttribute('href'))!);
  expect(draft.protocol).toBe('mailto:');
  expect(draft.searchParams.get('body')).not.toMatch(/vercel|bypass/i);
  expect(draft.pathname).toBe(example.email);
  expect(draft.searchParams.get('body')).toContain('12.34%');
  expect(draft.searchParams.get('body')).toContain('UTC calendar month');
  expect(draft.searchParams.get('body')).toContain('highest previous month-end value');
  expect(draft.searchParams.get('body')).toContain('Losses carry forward until recovered');
  expect(draft.searchParams.get('body')).toContain('does not authorize a debit');
  expect(draft.searchParams.get('body')).toContain('No payments are collected.');
  await button('Copy invitation').click();
  expect(await page.evaluate(() => document.documentElement.dataset.copied)).toBe(draft.searchParams.get('body'));
  await button('Copy signup link').click();
  expect(await page.evaluate(() => document.documentElement.dataset.copied)).toBe(new URL('/?signup=1', baseURL).href);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await button('Revoke invitation').click();
  expect(changes).toEqual([{ op: 'invite', email: example.email, name: example.name, rateBps: 1234 }]);
  await button('Confirm revocation').click();
  await expect(page.getByText('Invitation revoked.')).toBeVisible();
  await page.getByRole('button', { name: /cam@example.test.*Revoked/ }).click();
  await expect(page.getByRole('link', { name: 'Draft email' })).toHaveCount(0);
  await button('Invite again').click();
  await expect(page.getByLabel('Client email')).toHaveValue(example.email);
  await expect(page.getByLabel('Commission rate (%)')).toHaveValue('12.34');
  expect(changes[1]).toEqual({ op: 'revokeInvite', id: example.id });
});

test('keep duplicate-invite errors visible and review a verified client from the filtered history', async ({ page, baseURL }) => {
  const changes = await setup(page, baseURL!, [{ ...example }, {
    ...example, id: '00000000-0000-4000-8000-000000000004', name: 'Lee', email: client.email,
    status: 'registered', clientId: client.id,
  }]);
  await page.getByRole('button', { name: 'Add client', exact: true }).click();
  await page.getByLabel('Client email').fill(example.email);
  await page.getByLabel('Commission rate (%)').fill('0');
  await page.getByRole('button', { name: 'Create invitation' }).click();
  await expect(page.getByRole('alert')).toContainText('already exists');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.getByLabel('Filter invitations').selectOption('registered');
  await expect(page.getByRole('button', { name: /cam@/ })).toHaveCount(0);
  await page.getByLabel('Search invitations').fill('LEE@');
  await page.getByRole('button', { name: /lee@/ }).click();
  await expect(page.getByRole('button', { name: 'Revoke invitation' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Review client' }).click();
  await expect(page.getByRole('button', { name: 'Approve client' })).toBeVisible();
  await expect(page.getByLabel('Commission rate (%)')).toHaveValue('12.34');
  expect(changes).toEqual([{ op: 'invite', email: example.email, name: '', rateBps: 0 }]);
});

test('only resend verification after confirmation, with no browser-supplied address', async ({page,baseURL})=>{
  const changes = await setup(page,baseURL!,[{...example,status:'unverified'}]);
  await page.getByRole('button',{name:'Invitations',exact:true}).click();
  await page.getByRole('button',{name:/cam@example.test/}).click();
  await page.getByRole('button',{name:'Resend verification'}).click();
  expect(changes).toEqual([]);
  await page.getByRole('button',{name:'Request confirmation email'}).click();
  await expect(page.getByText(/Confirmation requested/)).toBeVisible();
  expect(changes).toEqual([{op:'resendVerification',id:example.id}]);
});


test('owner can share the generic signup page without creating an invitation or copying admin state', async ({page,baseURL})=>{
  const changes = await setup(page,baseURL!);
  await page.getByRole('button',{name:'Copy signup link',exact:true}).click();
  await expect(page.getByText('Link copied',{exact:true})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.dataset.copied)).toBe(new URL('/?signup=1',baseURL).href);
  expect(changes).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
