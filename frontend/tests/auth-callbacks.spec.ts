import { test, expect } from '@playwright/test';

test.describe('Auth email callbacks', () => {
  test('confirmation tokens are removed without silently adopting the link identity', async ({ page }) => {
    const requests: string[] = [];
    await page.route('**/api/auth', async (route) => {
      requests.push(route.request().method());
      await route.fulfill({ status: 401, json: { error: 'Sign in to continue' } });
    });
    await page.goto('/#access_token=another-users-access&refresh_token=another-users-refresh&type=signup');
    await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
    await expect(page.getByRole('status')).toContainText('Sign in with your email and password');
    await expect.poll(() => new URL(page.url()).hash).toBe('');
    expect(requests).toEqual([]);
    expect((await page.context().cookies()).filter((cookie) => cookie.name.startsWith('boi_'))).toEqual([]);
  });

  test('recovery asks for the target email and returns to normal sign-in after success', async ({ page }) => {
    const posts: Record<string, unknown>[] = [];
    await page.route('**/api/auth', async (route) => {
      if (route.request().method() === 'POST') {
        posts.push(route.request().postDataJSON());
        await route.fulfill({ json: { success: true, authenticated: false, message: 'Password updated. Sign in with your email and new password.' } });
      } else {
        await route.fulfill({ status: 401, json: { error: 'Sign in to continue' } });
      }
    });
    await page.goto('/#access_token=recovery-access&refresh_token=discarded-refresh&type=recovery');
    await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
    await page.getByLabel('Email address for this reset link').fill('member@example.test');
    await page.getByLabel('New password', { exact: true }).fill('a-new-test-password');
    await page.getByRole('button', { name: 'Save new password' }).click();
    await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
    await expect(page.getByRole('status')).toContainText('Password updated');
    await expect(page.getByLabel('Password', { exact: true })).toHaveValue('');
    expect(posts).toEqual([{ action: 'reset', access_token: 'recovery-access', email: 'member@example.test', password: 'a-new-test-password' }]);
    expect(new URL(page.url()).hash).toBe('');
  });

  test('rejected recovery stays on the reset screen and shows the error', async ({ page }) => {
    await page.route('**/api/auth', async (route) => {
      await route.fulfill({ status: 400, json: { error: 'Enter the email address this reset link was sent to' } });
    });
    await page.goto('/#access_token=other-person-access&refresh_token=other-person-refresh&type=recovery');
    await page.getByLabel('Email address for this reset link').fill('visitor@example.test');
    await page.getByLabel('New password', { exact: true }).fill('a-new-test-password');
    await page.getByRole('button', { name: 'Save new password' }).click();
    await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
    await expect(page.getByRole('alert')).toContainText('email address this reset link was sent to');
  });

  test('expired link errors are visible and removed from the address bar', async ({ page }) => {
    await page.goto('/#error=access_denied&error_description=Email+link+is+invalid+or+has+expired');
    await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
    await expect(page.getByRole('alert')).toContainText('email link has expired');
    expect(new URL(page.url()).hash).toBe('');
  });
});
