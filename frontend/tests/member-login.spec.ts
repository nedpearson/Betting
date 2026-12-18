import { test, expect, type Page } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

async function mockAccess(page: Page) {
  const calls: { op: string | null, data: Record<string, unknown> }[] = [];
  let sessionReads = 0;
  await page.route('**/api/**', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname !== '/api/members') return route.fulfill({ status: 403, json: {} });
    const op = url.searchParams.get('op');
    if (op === 'session' && request.method() === 'GET') {
      sessionReads++;
      return route.fulfill({ status: 401, json: { error: 'Sign in to continue' } });
    }
    if (request.method() !== 'POST') return route.fulfill({ status: 405, json: {} });
    const data = request.postDataJSON();
    calls.push({ op, data });
    if (op === 'login' && data.identifier === 'invalid') {
      return route.fulfill({ status: 401, json: { error: 'Invalid credentials.' } });
    }
    return route.fulfill({ json: { success: true, message: 'Check your email.' } });
  });
  return { calls, sessionReads: () => sessionReads };
}

test('Signup checks username, age and password, then asks the client to sign in', async ({ page }) => {
  const { calls } = await mockAccess(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Create an account' }).click();
  await expect(page.getByRole('heading', { name: 'Create an account' })).toBeFocused();
  const submit = page.getByRole('button', { name: 'Create account', exact: true });
  const username = page.getByLabel('Username', { exact: true });
  await username.fill('4bad');
  await page.getByLabel('Email address', { exact: true }).fill('Member@Example.com');
  const password = page.getByLabel('Password', { exact: true });
  await password.fill('demo-password');
  await submit.click();
  await expect(username).toBeFocused();
  await username.fill('Member_42');
  await submit.click();
  await expect(page.getByRole('checkbox')).toBeFocused();
  await page.getByRole('checkbox').check();
  await password.fill('too-short');
  await submit.click();
  await expect(password).toBeFocused();
  expect(calls).toEqual([]);
  await password.fill('demo-password');
  await submit.click();
  await expect(page.getByRole('status')).toHaveText('Check your email.');
  await expect(password).toHaveValue('');
  expect(calls).toEqual([{ op: 'signup', data: {
    username: 'member_42', email: 'member@example.com', password: 'demo-password', adult: true,
  } }]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
});

test('Login supports both username and email and checks the session after password login', async ({ page }) => {
  const { calls, sessionReads } = await mockAccess(page);
  await page.goto('/');
  const identifier = page.getByLabel('Username or email');
  await identifier.fill('invalid');
  await page.getByLabel('Password', { exact: true }).fill('legacy-demo');
  const submit = page.getByRole('button', { name: 'Sign in', exact: true });
  await submit.click();
  await expect(page.getByRole('alert')).toHaveText('Invalid credentials.');
  await identifier.fill('member@example.com');
  await page.getByLabel('Password', { exact: true }).fill('legacy-demo');
  const before = sessionReads();
  await submit.click();
  await expect.poll(sessionReads).toBeGreaterThan(before);
  expect(calls).toEqual([
    { op: 'login', data: { identifier: 'invalid', password: 'legacy-demo' } },
    { op: 'login', data: { identifier: 'member@example.com', password: 'legacy-demo' } },
  ]);
});

test('Recovery uses only the explicit reset request. Confirmation links never establish a session', async ({ page }) => {
  const { calls } = await mockAccess(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Forgot password?' }).click();
  await page.getByLabel('Email address').fill('member@example.com');
  await page.getByRole('button', { name: 'Email reset link' }).click();
  await expect(page.getByRole('status')).toHaveText('Check your email.');
  expect(calls).toEqual([{ op: 'forgot', data: { email: 'member@example.com' } }]);

  // A link in an email opens a fresh document, independent of any login form.
  await page.goto('/?link=1#access_token=fixture1&refresh_token=fixture2&type=recovery');
  await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
  expect(new URL(page.url()).hash).toBe('');
  expect(calls).toHaveLength(1);
  await page.getByLabel('Email address').fill('member@example.com');
  await page.getByLabel('New password', { exact: true }).fill('new-demo-password');
  await page.getByRole('button', { name: 'Save new password' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  expect(calls[1]).toEqual({ op: 'reset', data: {
    email: 'member@example.com', password: 'new-demo-password', access_token: 'fixture1',
  } });
  await page.goto('/?link=2#access_token=fixture1&refresh_token=fixture2&type=signup');
  await expect(page.getByRole('status')).toContainText('Sign in to continue');
  expect(new URL(page.url()).hash).toBe('');
  await page.goto('/?link=3#error=expired&error_description=token-expired&type=recovery');
  await expect(page.getByRole('alert')).toContainText('incomplete or expired');
  expect(new URL(page.url()).hash).toBe('');
  expect(calls).toHaveLength(2);
});

test('invitation opens signup without granting privileges and honors a recovery link first', async ({page})=>{
  const {calls} = await mockAccess(page);
  await page.goto('/?signup=1');
  await expect(page.getByRole('heading',{name:'Create an account'})).toBeVisible();
  await expect(page.getByLabel('Email address')).toHaveValue('');
  await page.goto('/?signup=1#type=recovery&access_token=sample');
  await expect(page.getByRole('heading',{name:'Choose a new password'})).toBeVisible();
  expect(page.url()).not.toContain('access_token');
  expect(calls).toEqual([]);
});
