import { expect, test, type Page } from '@playwright/test';
import type { Ticket } from '../src/membership';

test.use({ serviceWorkers: 'block' });

const client = {
  id: '00000000-0000-4000-8000-000000000001', username: 'river', email: 'river@example.test', role: 'client',
  status: 'pending', rateBps: 0, feeVersion: 1, acceptedVersion: null, acceptedAt: null,
  netCents: 0, peakCents: 0, commissionCents: 0, syncEnabled: false, marketEnabled: false,
};
const admin = { ...client, id: '00000000-0000-4000-8000-000000000002', username: 'admin', email: 'admin@example.test', role: 'owner', status: 'active' };
const ticketId = '00000000-0000-4000-8000-000000000003';
const now = '2026-12-18T12:00:00Z';
const subject = 'Account approval';
const body = 'Is my registration complete?';
const makeTicket = (): Ticket => ({
  id: ticketId, clientId: client.id, subject, status: 'open', updatedAt: now,
  messages: [{ author: 'client', body, createdAt: now }],
});

async function setup(page: Page, baseURL: string, owner = false) {
  const user = owner ? admin : client;
  const tickets: Ticket[] = owner ? [makeTicket()] : [];
  const writes: unknown[] = [];
  await page.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== new URL(baseURL).origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return req.method() === 'GET' ? route.continue() : route.abort();
    if (url.pathname !== '/api/members') return owner
      ? route.fulfill({ json: { markets: [], feeds: [], agents: [], opportunities: [] } }) : route.abort();
    const op = url.searchParams.get('op');
    if (op === 'session') return route.fulfill({ json: { user } });
    if (req.headers()['x-boi-member'] !== user.id) return route.abort();
    if (req.method() === 'GET') {
      if (op === 'clients' && owner) return route.fulfill({ json: { clients: [client] } });
      if (op === 'invitations' && owner) return route.fulfill({ json: { invitations: [] } });
      if (op === 'tickets') return route.fulfill({ json: { tickets } });
      return route.abort();
    }
    const data = req.postDataJSON();
    writes.push({ op, ...data });
    if (op === 'openTicket' && !owner) tickets.push(makeTicket());
    else if (data.id === ticketId && op === 'ticketStatus' && owner) tickets[0].status = data.status;
    else if (data.id === ticketId && op === 'replyTicket') tickets[0].messages.push({
      author: owner ? 'owner' : 'client', createdAt: now, body: data.body,
    });
    else return route.abort();
    return route.fulfill({ json: { success: true } });
  });
  await page.goto('/');
  if (owner) {
    await page.getByRole('button', { name: 'Manage clients' }).click();
    await page.getByRole('button', { name: /^Support/ }).click();
  } else await page.getByRole('button', { name: 'Get help' }).click();
  const inbox = page.getByRole('region', { name: 'Support inbox' });
  return { inbox, writes, tickets };
}

test('a pending client can request help and follow up before accepting terms', async ({ page, baseURL }) => {
  const { inbox, writes, tickets } = await setup(page, baseURL!);
  await expect(inbox.getByText('No requests yet')).toBeVisible();
  await inbox.getByRole('button', { name: 'New request' }).click();
  await expect(inbox).toContainText('Never share passwords');
  await inbox.getByLabel('Subject', { exact: true }).fill(' ' + subject + ' ');
  await inbox.getByLabel('Message', { exact: true }).fill('   ');
  const send = inbox.getByRole('button', { name: 'Send request' });
  await expect(send).toBeDisabled();
  await inbox.getByLabel('Message', { exact: true }).fill(body);
  await send.click();
  await expect(inbox.getByRole('status')).toContainText('Request sent');
  await inbox.getByRole('button', { name: /Account approval/ }).click();
  await expect(inbox.getByRole('button', { name: 'Resolve' })).toHaveCount(0);
  await expect(inbox).toContainText(body);
  tickets[0].messages.push({ author: 'owner', body: 'You are on the list.', createdAt: now });
  await inbox.getByRole('button', { name: 'Refresh requests' }).click();
  await expect(inbox).toContainText('You are on the list.');
  await inbox.getByLabel('Your reply').fill('Thanks!');
  await inbox.getByRole('button', { name: 'Send reply' }).click();
  await expect(inbox.getByText('Thanks!', { exact: true })).toBeVisible();
  expect(writes).toEqual([{ op: 'openTicket', subject, body }, { op: 'replyTicket', id: ticketId, body: 'Thanks!' }]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('owner can find, reply to, resolve and reopen a request without managing access', async ({ page, baseURL }) => {
  const { inbox, writes } = await setup(page, baseURL!, true);
  await inbox.getByLabel('Search requests').fill('river@');
  await inbox.getByRole('button', { name: /Account approval/ }).click();
  await expect(inbox.getByRole('button', { name: /river.*View account/ })).toBeVisible();
  await expect(inbox).toContainText(body);
  const reply = 'Please check your approval status.';
  await inbox.getByLabel('Your reply').fill(reply);
  await page.route('**/api/members?op=replyTicket', route =>
    route.fulfill({ status: 429, json: { error: 'Please wait.' } }), { times: 1 });
  await inbox.getByRole('button', { name: 'Send reply' }).click();
  await expect(inbox.getByRole('alert')).toHaveText('Please wait.');
  await expect(inbox.getByLabel('Your reply')).toHaveValue(reply);
  await inbox.getByRole('button', { name: 'Send reply' }).click();
  await expect(inbox.getByText(reply, { exact: true })).toBeVisible();
  await inbox.getByRole('button', { name: 'Resolve', exact: true }).click();
  await expect(inbox.getByRole('button', { name: 'Send reply' })).toHaveCount(0);
  await inbox.getByRole('button', { name: 'Reopen' }).click();
  await expect(inbox.getByLabel('Your reply')).toHaveValue('');
  expect(writes).toEqual([
    { op: 'replyTicket', id: ticketId, body: reply },
    { op: 'ticketStatus', id: ticketId, status: 'resolved' },
    { op: 'ticketStatus', id: ticketId, status: 'open' },
  ]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('switching requests keeps each draft private to its conversation', async ({ page, baseURL }) => {
  const { inbox, writes, tickets } = await setup(page, baseURL!, true);
  await inbox.getByRole('button', { name: /Account approval/ }).click();
  await inbox.getByLabel('Your reply').fill('Draft for registration.');
  tickets.push({
    ...makeTicket(), id: '00000000-0000-4000-8000-000000000004', clientId: '00000000-0000-4000-8000-000000000005',
    subject: 'Statement question', messages: [{ author: 'client', body: '<img src=x>', createdAt: now }],
  });
  await inbox.getByRole('button', { name: 'Refresh requests' }).click();
  await inbox.getByRole('button', { name: 'All requests' }).click();
  await inbox.getByRole('button', { name: /Statement question/ }).click();
  await expect(inbox.getByLabel('Your reply')).toHaveValue('');
  await expect(inbox.getByText('<img src=x>')).toBeVisible();
  await expect(inbox.locator('img')).toHaveCount(0);
  await inbox.getByRole('button', { name: 'All requests' }).click();
  await inbox.getByRole('button', { name: /Account approval/ }).click();
  await expect(inbox.getByLabel('Your reply')).toHaveValue('Draft for registration.');
  expect(writes).toEqual([]);
});
