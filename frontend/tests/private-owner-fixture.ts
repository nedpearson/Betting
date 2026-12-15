import type { Page } from '@playwright/test';

export const PRIVATE_WATCHLIST_KEY = 'boi_user_watchlist';

// Seed only an empty browser context. A reload must keep changes made by the UI.
export async function seedPrivateWatchlist(page: Page, tickers: string[] = []) {
  await page.addInitScript(({ key, initial }) => {
    if (localStorage.getItem(key) === null) localStorage.setItem(key, JSON.stringify(initial));
  }, { key: PRIVATE_WATCHLIST_KEY, initial: tickers });
}

export async function privateOwnerFixture(page: Page, saved: string[] = []) {
  const state = { requests: [] as { method: string; path: string }[] };
  await seedPrivateWatchlist(page, saved);
  const markets = [
    { ticker: 'FIXTURE-OWNER-HOLDING', title: 'Fixture owner holding', category: 'General', status: 'active',
      yes_bid: '0.40', yes_ask: '0.44', no_ask: '0.63', close_time: '2099-12-14T18:30:00Z', is_stale: false },
    { ticker: 'FIXTURE-LEGACY-SAVED', title: 'Fixture previously saved bet', category: 'General', status: 'active',
      yes_bid: '0.20', yes_ask: '0.24', no_ask: '0.80', close_time: '2099-12-15T18:30:00Z', is_stale: false },
  ];
  await page.route('**/api/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    state.requests.push({ method: request.method(), path: url.pathname });
    if (request.method() !== 'GET')
      return route.fulfill({ status: 403, json: { error: 'Private owner fixture blocks every write, including orders and settings.' } });
    if (url.pathname === '/api/auth')
      return route.fulfill({ status: 404, json: { error: 'Member authentication is not part of this private production release.' } });
    if (url.pathname === '/api/stream')
      return route.fulfill({ contentType: 'text/event-stream', body: ': fixture\n\n' });
    const portfolio = {
      // Preserve the production response shape: no member fields or status required.
      starting_bankroll: null, available_cash: '173.25', portfolio_value: '8.75', total_equity: '182.00',
      total_cost_basis: '0.88', total_open_risk: '0.88', unrealized_pnl: '0.04', realized_pnl: '0.00',
      total_fees: '0.02', drawdown_pct: null, open_positions_count: 1,
      positions: [{ ticker: 'FIXTURE-OWNER-HOLDING', side: 'YES', contracts: '2.00',
        avg_entry: '0.44', current_value: '0.92', unrealized_pnl: '0.04', cost_basis: '0.88',
        fees_paid: '0.02', max_payout: '2.00', realized_pnl: '0.00' }],
      positions_complete: true, orders: [], resting_orders: [], recent_fills: [],
      verified_at: new Date().toISOString(),
    };
    const data: Record<string, unknown> = {
      '/api/markets': { markets },
      '/api/opportunities': { opportunities: [] },
      '/api/best_trade': { available: false, status: 'NO QUALIFIED TRADE AVAILABLE' },
      '/api/portfolio': portfolio,
      '/api/settings/kalshi': { connected: true, key_id: 'fixture-owner-key',
        balance_dollars: '173.25', portfolio_value_dollars: '8.75', mode: 'fixture' },
      '/api/kill_switch': { is_halted: true },
      '/api/health': { feeds: [] },
      '/api/agents': { agents: [] },
      '/api/calibration': null,
    };
    return route.fulfill({ json: data[url.pathname] ?? {} });
  });
  return state;
}
