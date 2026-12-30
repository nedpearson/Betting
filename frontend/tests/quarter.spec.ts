import { expect, test } from '@playwright/test';
import { openMoreSection, openPrimary } from './navigation';
import { asOf, durationOnly, expectNoShortPredictions, setupBoard, short } from './quarter-fixture';

test.use({ serviceWorkers: 'block' });

test('My Bets keeps short-window depth, exact links and after-fee scenarios without trade instructions', async ({page}) => {
  const {calls,feed} = await setupBoard(page);
  // BTC is identified by the position alone, the second by the catalog,
  // and the final unlisted market by the independently checked order book.
  feed.markets = [durationOnly];
  const unlisted = 'KXAUX-EXTRA-00';
  const positions = [short.ticker, durationOnly.ticker, unlisted].map(ticker => ({
    ticker, side:'NO', contracts:'10.00', max_payout:'10.00', cost_basis:'8.20',
    cost_basis_excludes_fees:true, fees_paid:'0.12', realized_pnl:'0.00',
  }));
  await page.route('**/api/portfolio**', route => route.fulfill({json:{
    status:'verified_live', verified_at:asOf, positions, positions_complete:true,
    open_positions_count:3, total_cost_basis:'24.60', total_open_risk:'24.60',
    available_cash:'100.00', portfolio_value:'20.00', total_equity:'120.00',
    orders:[], resting_orders:[], resting_orders_complete:true, recent_fills:[],
  }}));
  await page.route('**/api/markets**', route => {
    const query = new URL(route.request().url()).searchParams;
    if (query.get('view')!=='position_exit') return route.fallback();
    const ticker=query.get('ticker');
    return route.fulfill({json:{ticker,fetched_at:asOf,close_time:short.close_time,
      ...(ticker===unlisted ? {open_time:asOf} : {}), yes:[[.5,15]], no:[[.48,4],[.42,10]], feeRate:.07}});
  });
  await page.goto('/?tab=portfolio');
  const cards = page.getByRole('region',{name:'Current bets'}).getByRole('article');
  await expect(cards.filter({hasText:'15-minute contract · Prices only'})).toHaveCount(3);
  await expect(cards.filter({hasText:'Estimated P&L at bids −$4.05'})).toHaveCount(3);
  await expect(cards.first().getByRole('link')).toHaveAttribute('href',
    'https://kalshi.com/markets/kxbtc15m/btc-15-min/kxbtc15m-26dec261300?op_market_ticker='+short.ticker);
  const plan = page.getByRole('region',{name:'Portfolio plan'});
  await plan.getByRole('button',{name:'Bid depth'}).click();
  await expect(plan.getByText(/Simulated fill/)).toHaveCount(3);
  await expect(plan).toContainText('No recommended trades');
  await expect(page.getByText(/Sell NO at|buy YES at|SELL 10 NO|BUY 10 YES|Choose one route/)).toHaveCount(0);
  expect(calls.forbidden).toEqual([]);
});

test('Discover loads a short quote only on request and leaves side selection to the user', async ({ page, isMobile }) => {
  const { weather, calls } = await setupBoard(page);
  const event = { title: 'Bitcoin exchange example', category: 'Crypto', event_ticker: short.event_ticker, series_ticker: 'KXBTC15M' };
  await page.route('**/api/markets**', route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get('view') === 'catalog') return route.fulfill({ json: { events: [event], cursor: '', retrieved: asOf } });
    if (params.get('view') === 'contracts' && params.get('event') === event.event_ticker)
      return route.fulfill({ json: { contracts: [short], cursor: '' } });
    return route.fallback();
  });

  await openMoreSection(page, isMobile, 'Browse all markets');
  const panel = page.getByRole('region', { name: 'BridgeBox Discover' });
  await expect(panel).toBeVisible();
  await expectNoShortPredictions(page);
  expect(calls.catalog).toEqual([]);
  await panel.getByRole('button', { name: 'Load exchange event catalog' }).click();
  await panel.getByRole('button', { name: /Bitcoin exchange example/ }).click();
  const summary = panel.locator('summary').filter({ hasText: short.title });
  await expect(summary).toContainText('YES midpoint 64.5%');
  await expect(summary).toContainText('NO midpoint 35.5%');
  await summary.click();
  await expect(panel.getByText(short.rules_primary, { exact: true })).toBeVisible();
  const review = panel.getByRole('region', { name: 'Contract review', exact: true });
  await expect(review.getByRole('button', { pressed: true })).toHaveCount(0);
  const link = review.getByRole('link', { name: 'Continue on Kalshi' });
  const target = 'https://kalshi.com/markets/kxbtc15m/btc-15-min/kxbtc15m-26dec261300?op_market_ticker=' + short.ticker;
  await expect(link).toHaveAttribute('href', target);
  await review.getByRole('button', { name: /Review YES/ }).click();
  await expect(link).toHaveAttribute('href', target + '&op_order_side=yes');
  await expectNoShortPredictions(page);
  await openPrimary(page, isMobile, 'Find bets');
  await expect(weather).toBeVisible();
  await expect(page.getByText(short.title)).toHaveCount(0);
  expect(calls.catalog).toEqual(['catalog', 'contracts']);
  expect(calls.forbidden).toEqual([]);
});
