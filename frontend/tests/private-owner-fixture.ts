import type { Page } from '@playwright/test';

export const PRIVATE_WATCHLIST_KEY = 'boi_user_watchlist';

// Seed only an empty browser context. A reload must keep changes made by the UI.
export async function seedPrivateWatchlist(page: Page, tickers: string[] = []) {
  await page.addInitScript(({ key, initial }) => {
    if (localStorage.getItem(key) === null) localStorage.setItem(key, JSON.stringify(initial));
  }, { key: PRIVATE_WATCHLIST_KEY, initial: tickers });
}

export async function privateOwnerFixture(page: Page, saved: string[] = []) {
  const pendingPortfolio: (() => void)[] = [];
  const state = {
    requests: [] as { method: string; path: string }[],
    availableCash: '173.25',
    totalEquity: '182.00',
    portfolioUnavailable: false,
    holdPortfolio: false,
    allowKeyVerification: false,
    allowKillSwitchWrites: false,
    isHalted: true,
    keyChecks: [] as Record<string, unknown>[],
    releaseNextPortfolio() {
      pendingPortfolio.shift()?.();
    },
    releasePortfolio() {
      state.holdPortfolio = false;
      pendingPortfolio.splice(0).forEach(resolve => resolve());
    },
  };
  await seedPrivateWatchlist(page, saved);
  const markets = [
    { ticker: 'FIXTURE-OWNER-HOLDING', title: 'Fixture owner holding', category: 'General', status: 'active',
      yes_bid: '0.40', yes_ask: '0.44', no_bid: '0.56', no_ask: '0.60', close_time: '2099-12-14T18:30:00Z', is_stale: false },
    { ticker: 'FIXTURE-LEGACY-SAVED', title: 'Fixture previously saved bet', category: 'General', status: 'active',
      yes_bid: '0.20', yes_ask: '0.24', no_bid: '0.76', no_ask: '0.80', close_time: '2099-12-15T18:30:00Z', is_stale: false },
  ];
  await page.route('**/api/**', async route => {
    if (isOwnerSession(route)) return route.fulfill({json:ownerSession});
    const request = route.request();
    const url = new URL(request.url());
    state.requests.push({ method: request.method(), path: url.pathname });
    if (request.method() === 'POST' && url.pathname === '/api/settings/kalshi' && state.allowKeyVerification) {
      state.keyChecks.push(request.postDataJSON());
      return route.fulfill({ json: { connected: true, balance_dollars: '999.99', mode: 'fixture-verification-only' } });
    }
    if (request.method() === 'POST' && url.pathname === '/api/kill_switch' && state.allowKillSwitchWrites) {
      state.isHalted = url.searchParams.get('action') !== 'resume';
      return route.fulfill({ json: { is_halted: state.isHalted, status: state.isHalted ? 'HALTED' : 'ACTIVE' } });
    }
    if (request.method() !== 'GET')
      return route.fulfill({ status: 403, json: { error: 'Private owner fixture blocks every write, including orders and settings.' } });
    if (url.pathname === '/api/auth')
      return route.fulfill({ status: 404, json: { error: 'Member authentication is not part of this private production release.' } });
    if (url.pathname === '/api/stream')
      return route.fulfill({ contentType: 'text/event-stream', body: ': fixture\n\n' });
    const availableCash = state.availableCash;
    const totalEquity = state.totalEquity;
    if (url.pathname === '/api/portfolio') {
      if (state.holdPortfolio) await new Promise<void>(resolve => pendingPortfolio.push(resolve));
      if (state.portfolioUnavailable) return route.fulfill({ status: 503, json: {
        status: 'unavailable', error: 'Fixture account refresh unavailable',
        available_cash: null, portfolio_value: null, total_equity: null,
      } });
    }
    const portfolio = {
      // Match the verified private-owner production response, with no member fields.
      status: 'verified_live',
      starting_bankroll: null, available_cash: availableCash, portfolio_value: '8.75', total_equity: totalEquity,
      total_cost_basis: '0.88', total_open_risk: '0.88', unrealized_pnl: '0.04', realized_pnl: '0.00',
      total_fees: '0.02', drawdown_pct: null, open_positions_count: 1,
      positions: [{ ticker: 'FIXTURE-OWNER-HOLDING', side: 'YES', contracts: '2.00',
        avg_entry: '0.44', current_value: '0.92', unrealized_pnl: '0.04', cost_basis: '0.88',
        fees_paid: '0.02', max_payout: '2.00', realized_pnl: '0.00' }],
      positions_complete: true, orders: [], resting_orders: [], recent_fills: [],
      verified_at: new Date().toISOString(),
    };
    const data: Record<string, unknown> = {
      '/api/markets': { markets: markets.map(market => ({ ...market, fetched_at: new Date().toISOString() })) },
      '/api/opportunities': { opportunities: [] },
      '/api/best_trade': { available: false, status: 'NO QUALIFIED TRADE AVAILABLE' },
      '/api/portfolio': portfolio,
      '/api/settings/kalshi': { connected: true, key_id: 'fixture-owner-key',
        balance_dollars: '173.25', portfolio_value_dollars: '8.75', mode: 'fixture' },
      '/api/kill_switch': { is_halted: state.isHalted },
      '/api/health': { feeds: [] },
      '/api/agents': { agents: [] },
      '/api/calibration': null,
    };
    return route.fulfill({ json: data[url.pathname] ?? {} });
  });
  return state;
}

export const ownerSession = {user:{id:'owner-fixture',role:'owner',email:'owner@example.test',username:'owner',
  status:'active',rateBps:0,feeVersion:1,acceptedVersion:1,syncEnabled:false,marketEnabled:false}};
export function isOwnerSession(route: import('@playwright/test').Route) {
  const url = new URL(route.request().url());
  return route.request().method()==='GET' && url.pathname==='/api/members' && url.searchParams.get('op')==='session';
}
