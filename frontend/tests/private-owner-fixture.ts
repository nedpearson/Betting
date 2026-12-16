import type { Page } from '@playwright/test';

export const PRIVATE_WATCHLIST_KEY = 'boi_user_watchlist';
const owner = { id: 'fixture-owner', email: 'owner@fixture.invalid', role: 'owner' };

export async function privateOwnerFixture(page: Page, saved: string[] = []) {
  const pendingPortfolio: (() => void)[] = [];
  const state = {
    requests: [] as { method: string; path: string }[],
    sessionReads: 0,
    memberAccountReads: 0,
    saved: [...saved],
    watchlistReads: 0,
    watchlistChanges: [] as { method: string; ticker: string }[],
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
    if (url.pathname === '/api/auth') {
      const resource = url.searchParams.get('resource');
      if (resource === 'watchlist') {
        if (request.method() === 'GET') {
          state.watchlistReads += 1;
          return route.fulfill({ json: { tickers: state.saved } });
        }
        if (request.method() === 'POST' || request.method() === 'DELETE') {
          const { ticker } = request.postDataJSON();
          if (typeof ticker !== 'string' || !markets.some(market => market.ticker === ticker))
            return route.fulfill({ status: 400, json: { error: 'Unsupported fixture ticker' } });
          state.watchlistChanges.push({ method: request.method(), ticker });
          state.saved = request.method() === 'POST'
            ? [...new Set([...state.saved, ticker])]
            : state.saved.filter(savedTicker => savedTicker !== ticker);
          return route.fulfill({ json: { success: true } });
        }
      }
      if (resource === 'kalshi') {
        state.memberAccountReads += 1;
        return route.fulfill({ status: 403, json: { error: 'Owner fixture must use the owner portfolio endpoint' } });
      }
      if (!resource && !url.searchParams.has('action') && request.method() === 'GET') {
        state.sessionReads += 1;
        return route.fulfill({ json: { authenticated: true, user: owner } });
      }
      return route.fulfill({ status: 403, json: { error: 'Unsupported fixture authentication action' } });
    }
    if (request.method() === 'POST' && url.pathname === '/api/settings/kalshi' && state.allowKeyVerification) {
      state.keyChecks.push(request.postDataJSON());
      return route.fulfill({ json: { connected: true, balance_dollars: '999.99', mode: 'fixture-verification-only' } });
    }
    if (request.method() === 'POST' && url.pathname === '/api/kill_switch' && state.allowKillSwitchWrites) {
      state.isHalted = url.searchParams.get('action') !== 'resume';
      return route.fulfill({ json: { is_halted: state.isHalted, status: state.isHalted ? 'HALTED' : 'ACTIVE' } });
    }
    if (request.method() !== 'GET')
      return route.fulfill({ status: 403, json: { error: 'Owner fixture blocks all other writes, including orders.' } });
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
      '/api/markets': { markets },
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
