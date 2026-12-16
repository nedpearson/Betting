import { test, expect, type Page } from '@playwright/test';

// These tests mock the auth API. A controlling PWA service worker makes its
// own fetches, which bypass page.route and would hit the static preview server.
test.use({ serviceWorkers: 'block' });

async function openSignIn(page: Page, googleAvailable: boolean, path = '/') {
  const availability = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === '/api/auth' && url.searchParams.get('action') === 'providers';
  });
  await page.goto(path);
  const response = await availability;
  expect(response.fromServiceWorker()).toBe(false);
  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({ google: { available: googleAvailable } });
}

test.describe('Google sign-in', () => {
  test('unconfigured Google stays disabled while email login remains available', async ({ page }) => {
    await page.route('**/api/auth**', async (route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.get('action') === 'providers') {
        await route.fulfill({ json: { google: { available: false } } });
      } else {
        await route.fulfill({ status: 401, json: { error: 'Sign in to continue' } });
      }
    });
    await openSignIn(page, false);
    await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeDisabled();
    await expect(page.getByText('Google sign-in is not available yet. Use email below.')).toBeVisible();
    await expect(page.getByLabel('Email address')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeEnabled();
  });

  test('Google requires the age declaration and navigates only after the server starts the transaction', async ({ page }) => {
    const posts: unknown[] = [];
    await page.route('**/api/auth**', async (route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.get('action') === 'providers') {
        await route.fulfill({ json: { google: { available: true } } });
      } else if (route.request().method() === 'POST') {
        posts.push(route.request().postDataJSON());
        await route.fulfill({ json: { url: 'https://auth.example.test/auth/v1/authorize?provider=google&code_challenge=fixture' } });
      } else {
        await route.fulfill({ status: 401, json: { error: 'Sign in to continue' } });
      }
    });
    await page.route('https://auth.example.test/**', (route) => route.fulfill({
      contentType: 'text/html', body: '<h1>Google authorization fixture</h1>',
    }));
    await openSignIn(page, true);
    const button = page.getByRole('button', { name: 'Continue with Google' });
    await expect(button).toBeEnabled();
    await button.click();
    await expect(page.getByRole('alert')).toContainText('at least 18');
    expect(posts).toEqual([]);
    await page.getByRole('checkbox', { name: 'I confirm that I am at least 18 years old.' }).check();
    await button.click();
    await expect(page.getByRole('heading', { name: 'Google authorization fixture' })).toBeVisible();
    expect(posts).toEqual([{ action: 'google-start', is_adult: true }]);
  });

  test('provider start failures remain on sign-in and never claim an authenticated session', async ({ page }) => {
    await page.route('**/api/auth**', async (route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.get('action') === 'providers') {
        await route.fulfill({ json: { google: { available: true } } });
      } else if (route.request().method() === 'POST') {
        await route.fulfill({ status: 503, json: { error: 'Google sign-in is not available yet. Use email and password.' } });
      } else {
        await route.fulfill({ status: 401, json: { error: 'Sign in to continue' } });
      }
    });
    await openSignIn(page, true);
    await page.getByRole('checkbox', { name: 'I confirm that I am at least 18 years old.' }).check();
    await page.getByRole('button', { name: 'Continue with Google' }).click();
    await expect(page.getByRole('alert')).toContainText('Google sign-in is not available yet');
    await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeEnabled();
    expect((await page.context().cookies()).filter((cookie) => cookie.name.startsWith('boi_'))).toEqual([]);
  });

  test('failed callbacks and pasted authorization codes are cleared without any client token exchange', async ({ page }) => {
    const posts: unknown[] = [];
    await page.route('**/api/auth**', async (route) => {
      if (route.request().method() === 'POST') posts.push(route.request().postDataJSON());
      const url = new URL(route.request().url());
      if (url.searchParams.get('action') === 'providers') {
        await route.fulfill({ json: { google: { available: true } } });
      } else {
        await route.fulfill({ status: 401, json: { error: 'Sign in to continue' } });
      }
    });
    await openSignIn(page, true, '/?auth_error=google&code=another-browser-code&state=unbound&sb_flow_id=unbound');
    await expect(page.getByRole('alert')).toContainText('Google sign-in could not be verified or was cancelled');
    await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
    await expect.poll(() => new URL(page.url()).search).toBe('');
    expect(posts).toEqual([]);
  });
});
