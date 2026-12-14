import { test, expect } from '@playwright/test';

test.use({ serviceWorkers: 'block' });
test('WeatherEdge research workspace reuses existing market snapshot and preserves privacy', async ({ page, isMobile }) => {
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    if (route.request().method() !== 'GET') throw new Error('Unexpected write request');
    const data: Record<string, unknown> = {
      '/api/best_trade': { available: false, status: 'NO QUALIFIED TRADE AVAILABLE' },
      '/api/opportunities': { opportunities: [] },
      '/api/markets': { markets: [
        { ticker: 'KXHIGHCHI-TEST', title: 'Fixture temperature contract', status: 'active', is_stale: true },
        { ticker: 'KXBTC-TEST', title: 'Fixture crypto contract', status: 'active', is_stale: false }
      ] },
      '/api/agents': { agents: [] },
      '/api/portfolio': null,
      '/api/health': { feeds: [] },
      '/api/calibration': null,
      '/api/kill_switch': { is_halted: false },
      '/api/settings/kalshi': { connected: false }
    };
    if (url.pathname === '/api/stream') return route.fulfill({ status: 200, contentType: 'text/event-stream', body: ': fixture\n\n' });
    return route.fulfill({json: data[url.pathname] ?? {}});
  });
  await page.route('https://weatheredge.bridgebox.ai/**', route => route.abort());
  await page.goto('/');
  if (isMobile) {
    await page.locator('nav').getByRole('button', {name:'More', exact:true}).click();
    await page.getByText('WeatherEdge & Domain Intel', {exact:true}).click();
  } else {
    await page.getByRole('button', {name:'WeatherEdge & Intel', exact:true}).click();
  }
  const workspace = page.getByRole('region', {name:'WeatherEdge AI'});
  await expect(workspace).toBeVisible();
  await expect(workspace.getByRole('link', {name:'Open private WeatherEdge'})).toHaveAttribute('href','https://weatheredge.bridgebox.ai/');
  await expect(workspace.getByText('Fixture temperature contract')).toBeVisible();
  await expect(workspace.getByText('Fixture crypto contract')).toHaveCount(0);
  await expect(workspace.getByText(/calibration is not certified/)).toBeVisible();
  await expect(workspace.locator('iframe')).toHaveCount(0);
  await expect(workspace.getByRole('button')).toHaveCount(0);
});
