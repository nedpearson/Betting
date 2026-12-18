import { expect, test } from '@playwright/test';
import seed from '../src/forwardSummary.json' with { type: 'json' };
import { openMoreSection } from './navigation';
import { privateOwnerFixture } from './private-owner-fixture';

test.use({ serviceWorkers: 'block' });

test('phone setup generates locally on request, copies on demand and forgets on close', async ({ page, isMobile, baseURL }) => {
  const state = await privateOwnerFixture(page);
  const origin = new URL(baseURL!).origin;
  const summary = 'https://raw.githubusercontent.com/nedpearson/Betting/research-results/forward/summary.json';
  const blocked: string[] = [];
  await page.route('**/*', route => {
    const req = route.request();
    if (req.method() === 'GET') {
      if (req.url() === summary) return route.fulfill({ json: seed, headers: { 'access-control-allow-origin': '*' } });
      if (new URL(req.url()).origin === origin) return route.fallback();
    }
    blocked.push(req.method());
    return route.abort();
  });
  // Never touch the real clipboard or either external setup destination.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: {
      async writeText(value: string) {
        const matches = [...document.querySelectorAll('code')].some(node => node.textContent === value);
        if (!matches || !/^[a-f0-9]{40}$/.test(value)) throw Error('Unexpected clipboard content');
        document.documentElement.dataset.copied = 'yes';
      },
    } });
  });
  await page.goto('/');
  await openMoreSection(page, isMobile, 'Model accuracy');
  const panel = page.getByRole('region', { name: '30-day forward test' });
  const toggle = panel.getByRole('button', { name: 'Phone alerts' });
  const topic = panel.locator('code').filter({ hasText: /^[a-f0-9]{40}$/ });
  const generate = panel.getByRole('button', { name: 'Generate topic' });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(generate).toHaveCount(0);
  await toggle.click();
  await expect(panel.getByRole('link', { name: 'Add a GitHub Actions secret' }))
    .toHaveAttribute('href', 'https://github.com/nedpearson/Betting/settings/secrets/actions/new');
  await expect(panel.getByRole('link', { name: 'notification workflow' }))
    .toHaveAttribute('href', 'https://github.com/nedpearson/Betting/actions/workflows/paper-notifications.yml');
  await expect(panel.getByText('PAPER_NTFY_TOPIC', { exact: true })).toBeVisible();
  await expect(topic).toHaveCount(0);
  await generate.click();
  await expect(topic).toBeVisible();
  expect(await topic.evaluate(el => [location.href, ...Array.from(document.links, link => link.href),
    JSON.stringify(localStorage), JSON.stringify(sessionStorage)].every(value => !value.includes(el.textContent!)))).toBe(true);
  await expect(page.locator('html')).not.toHaveAttribute('data-copied', 'yes');
  await panel.getByRole('button', { name: 'Copy topic' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-copied', 'yes');
  await expect(panel.getByText('Topic copied')).toBeVisible();
  expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await toggle.click();
  await expect(topic).toHaveCount(0);
  await toggle.click();
  await expect(generate).toBeVisible();
  await expect(topic).toHaveCount(0);
  expect(blocked).toEqual([]);
  expect(state.requests.every(r => r.method === 'GET')).toBe(true);
});
