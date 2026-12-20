import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const bundled = await build({ entryPoints: [fileURLToPath(new URL('./api/_portfolio_mapping.ts', import.meta.url))], bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent' });
const { accountNumber, mapPosition, mapOrder, mapFill, mapPortfolio } = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'));
const checkedAt = '2026-12-14T20:00:00.000Z';
const holdings = { market_positions: [{ ticker: 'KXTEST-NO', position_fp: '-10.00', market_exposure_dollars: '3.0000', fees_paid_dollars: '0.1400', realized_pnl_dollars: '1.2500', last_updated_ts: '2026-12-14T19:50:00Z' }] };

test('a net NO holding uses positive contracts and remaining cost, never total historical spend', () => {
  const no = mapPosition({ ...holdings.market_positions[0], total_traded_dollars: '125.0000' });
  assert.equal(no.side, 'no');
  assert.equal(no.contracts, '10.00');
  assert.equal(no.cost_basis, '3.0000');
  assert.equal(no.avg_entry, '0.3000');
  assert.equal(no.max_payout, '10.0000');
  assert.equal(no.fees_paid, '0.1400');
  assert.equal(no.realized_pnl, '1.2500');
  assert.equal(no.current_value, null);
  assert.equal(no.unrealized_pnl, null);
  assert.equal(no.potential_profit, null);
});

test('fractional YES contracts retain quantity and the cost is not divided by signed NO quantity', () => {
  const yes = mapPosition({ ticker: 'FRACTION', position_fp: '2.50', market_exposure_dollars: '0.3750' });
  assert.equal(yes.side, 'yes');
  assert.equal(yes.contracts, '2.50');
  assert.equal(yes.avg_entry, '0.1500');
  assert.equal(yes.max_payout, '2.5000');
});

test('missing, malformed, or blank numbers remain unavailable while actual zero is retained', () => {
  for (const value of [null, undefined, '', '  ', '12broken', 'NaN', Infinity, {}, false]) assert.equal(accountNumber(value), null);
  assert.equal(accountNumber('0.0000'), 0);
  const absent = mapPosition({ ticker: 'UNKNOWN', position_fp: '', market_exposure_dollars: '' });
  assert.equal(absent.side, 'unknown');
  assert.equal(absent.contracts, null);
  assert.equal(absent.cost_basis, null);
  assert.equal(absent.avg_entry, null);
  assert.equal(absent.max_payout, null);
  assert.equal(absent.fees_paid, null);
});

test('balance valuation is separate from cost basis and never relabeled as risk or bankroll', () => {
  const result = mapPortfolio({ balance_dollars: '20.1250', portfolio_value_dollars: '4.5000', balance: 99999, portfolio_value: 99999, updated_ts: 1797274500 }, holdings, { orders: [] }, { fills: [] }, checkedAt);
  assert.equal(result.available_cash, '20.1250');
  assert.equal(result.portfolio_value, '4.5000');
  assert.equal(result.total_equity, '24.6250');
  assert.equal(result.total_cost_basis, '3.0000');
  for (const key of ['total_open_risk', 'starting_bankroll', 'unrealized_pnl', 'realized_pnl', 'drawdown_pct', 'total_fees']) assert.equal(result[key], null, key);
  assert.equal(result.verified_at, checkedAt);
  assert.equal(result.source_updated_ts, 1797274500);
});

test('zero balances are valid; absent or corrupt required account data fails closed', () => {
  const empty = { market_positions: [] };
  assert.equal(mapPortfolio({ balance: 0, portfolio_value: 0 }, empty, { orders: [] }, { fills: [] }, checkedAt).total_equity, '0.0000');
  assert.equal(mapPortfolio({ balance: 100, portfolio_value: 250 }, empty, { orders: [] }, { fills: [] }, checkedAt).total_equity, '3.5000');
  for (const balance of [{}, { balance_dollars: '', balance: 100, portfolio_value: 0 }, { balance: 0 }]) assert.equal(mapPortfolio(balance, empty, { orders: [] }, { fills: [] }, checkedAt), null);
  assert.equal(mapPortfolio({ balance: 0, portfolio_value: 0 }, {}, { orders: [] }, { fills: [] }, checkedAt), null);
  assert.equal(mapPortfolio({ balance: 0, portfolio_value: 0 }, { market_positions: [null] }, { orders: [] }, { fills: [] }, checkedAt), null);
});

test('zero net positions are excluded and paginated data cannot produce complete cost totals', () => {
  const result = mapPortfolio({ balance: 0, portfolio_value: 400 }, { ...holdings, market_positions: [...holdings.market_positions, { ticker: 'EXITED', position_fp: '0.00', market_exposure_dollars: '0.00' }], cursor: 'another-page' }, { orders: [], cursor: 'more-orders' }, { fills: [], cursor: 'more-fills' }, checkedAt);
  assert.equal(result.positions.length, 1);
  assert.equal(result.positions_complete, false);
  assert.equal(result.total_cost_basis, null);
  assert.equal(result.orders_complete, false);
  assert.equal(result.fills_complete, false);
});

test('NO orders report the NO leg price and preserve initial, filled, and remaining quantities', () => {
  const order = mapOrder({ order_id: 'O-1', ticker: 'KXTEST', side: 'no', action: 'buy', initial_count_fp: '20.00', remaining_count_fp: '16.00', fill_count_fp: '4.00', yes_price_dollars: '0.7000', no_price_dollars: '0.3000', status: 'resting' });
  assert.equal(order.price, '0.3000');
  assert.equal(order.outcome_side, 'no');
  assert.equal(order.contracts, '20.00');
  assert.equal(order.remaining_contracts, '16.00');
  assert.equal(order.filled_contracts, '4.00');
  assert.equal(mapOrder({ initial_count_fp: '10.00', remaining_count_fp: '0.00' }).remaining_contracts, '0.00');
});

test('NO buys debit the NO price plus fee; NO sales credit the NO price less fee', () => {
  const fixture = { fill_id: 'F-1', ticker: 'KXTEST', side: 'no', count_fp: '4.00', yes_price_dollars: '0.7000', no_price_dollars: '0.3000', fee_cost: '0.0400' };
  const buy = mapFill({ ...fixture, action: 'buy' });
  assert.equal(buy.total_cost, '1.2400');
  assert.equal(buy.cash_flow, '-1.2400');
  assert.equal(buy.net_proceeds, null);
  const sale = mapFill({ ...fixture, action: 'sell' });
  assert.equal(sale.price, '0.3000');
  assert.equal(sale.net_proceeds, '1.1600');
  assert.equal(sale.cash_flow, '1.1600');
  assert.equal(sale.total_cost, null);
  assert.equal(sale.outcome_side, 'yes');
});

test('canonical direction without a legacy action cannot invent a buy, side-specific price, or cash flow', () => {
  const fill = mapFill({ fill_id: 'F-new', outcome_side: 'no', book_side: 'ask', count_fp: '5.00', yes_price_dollars: '0.6000', no_price_dollars: '0.4000', fee_cost: '0.0000' });
  assert.equal(fill.outcome_side, 'no');
  for (const key of ['action', 'side', 'price', 'cash_flow', 'total_cost', 'net_proceeds']) assert.equal(fill[key], null, key);
  assert.equal(fill.yes_price, '0.6000');
  assert.equal(fill.no_price, '0.4000');
  assert.equal(mapOrder({ book_side: 'bid' }).outcome_side, 'yes');
});

test('missing leg price or fee cannot silently use the opposite price or a zero fee', () => {
  const wrongLeg = mapFill({ side: 'no', action: 'buy', count_fp: '5.00', yes_price_dollars: '0.7000', fee_cost: '0.00' });
  assert.equal(wrongLeg.price, null);
  assert.equal(wrongLeg.total_cost, null);
  const missingFee = mapFill({ side: 'yes', action: 'buy', count_fp: '5.00', yes_price_dollars: '0.7000' });
  assert.equal(missingFee.gross_amount, '3.5000');
  assert.equal(missingFee.fee, null);
  assert.equal(missingFee.total_cost, null);
});

// Synthetic regression for a live API shape: the fill's deprecated side can
// describe its canonical exposure even though its original order sold NO.
const inconsistentExit = {
  fill_id: 'F-exit', order_id: 'O-exit', ticker: 'KXTEST-EXIT',
  action: 'sell', side: 'yes', outcome_side: 'yes', count_fp: '8.00',
  yes_price_dollars: '0.2000', no_price_dollars: '0.8000', fee_cost: '0.0400',
};
const originalExitOrder = {
  order_id: 'O-exit', ticker: 'KXTEST-EXIT', action: 'sell', side: 'no',
  outcome_side: 'yes', book_side: 'bid', status: 'executed',
  initial_count_fp: '8.00', fill_count_fp: '8.00', remaining_count_fp: '0.00',
  yes_price_dollars: '0.3500', no_price_dollars: '0.6500',
};
const exitPortfolio = (orders, fill = inconsistentExit) => mapPortfolio(
  { balance: 0, portfolio_value: 0 }, { market_positions: [] },
  { orders }, { fills: [fill] }, checkedAt,
);
function unknownTransaction(fill) {
  for (const key of ['action', 'side', 'price', 'price_cents', 'gross_amount', 'cash_flow', 'total_cost', 'net_proceeds'])
    assert.equal(fill[key], null, key);
  assert.equal(fill.outcome_side, 'yes');
  assert.equal(fill.contracts, '8.00');
  assert.equal(fill.fee, '0.0400');
  assert.equal(fill.yes_price, '0.2000');
  assert.equal(fill.no_price, '0.8000');
}

test('a standalone fill with contradictory legacy direction cannot fabricate sale proceeds', () => {
  unknownTransaction(mapFill(inconsistentExit));
  unknownTransaction([inconsistentExit].map(mapFill)[0]);
});

test('a missing original order leaves contradictory fill cash flow unavailable', () => {
  unknownTransaction(exitPortfolio([]).recent_fills[0]);
  unknownTransaction(exitPortfolio([{ ...originalExitOrder, order_id: 'OTHER' }]).recent_fills[0]);
});

test('an exact original order reconciles the leg using the executed fill price and fee once', () => {
  const portfolio = exitPortfolio([originalExitOrder]);
  const fill = portfolio.recent_fills[0];
  assert.equal(portfolio.orders[0].price, '0.6500');
  assert.equal(fill.action, 'sell');
  assert.equal(fill.side, 'no');
  assert.equal(fill.outcome_side, 'yes');
  assert.equal(fill.price, '0.8000');
  assert.equal(fill.gross_amount, '6.4000');
  assert.equal(fill.net_proceeds, '6.3600');
  assert.equal(fill.cash_flow, '6.3600');
  assert.equal(fill.total_cost, null);
  assert.equal(portfolio.mapping_version, 3);
});

test('a matching ID is insufficient when order ticker, canonical direction, or original terms conflict', () => {
  for (const change of [
    { ticker: 'OTHER-MARKET' },
    { outcome_side: 'no' },
    { book_side: 'ask' },
    { action: 'buy', side: 'yes' },
    { side: 'yes' },
    { action: undefined },
  ]) unknownTransaction(exitPortfolio([{ ...originalExitOrder, ...change }]).recent_fills[0]);
});

test('duplicate original order IDs and conflicting orders never repair a fill', () => {
  unknownTransaction(exitPortfolio([originalExitOrder, { ...originalExitOrder }]).recent_fills[0]);
  const otherwiseConsistent = { ...inconsistentExit, side: 'no' };
  unknownTransaction(exitPortfolio([{ ...originalExitOrder, ticker: 'OTHER' }], otherwiseConsistent).recent_fills[0]);
});

test('contradictory or malformed canonical fields fail closed even when legacy terms look valid', () => {
  for (const change of [{ book_side: 'ask' }, { outcome_side: 'invalid' }, { book_side: 'invalid' }]) {
    const fill = mapFill({ ...inconsistentExit, side: 'no', ...change });
    assert.equal(fill.outcome_side, null);
    assert.equal(fill.action, null);
    assert.equal(fill.side, null);
    assert.equal(fill.cash_flow, null);
  }
});

test('contradictory ticker aliases cannot provide a standalone cash flow or an original-order join', () => {
  const conflictingFill = { ...inconsistentExit, market_ticker: 'OTHER-MARKET' };
  unknownTransaction(mapFill({ ...conflictingFill, side: 'no' }));
  unknownTransaction(exitPortfolio([originalExitOrder], conflictingFill).recent_fills[0]);
  unknownTransaction(exitPortfolio([{ ...originalExitOrder, market_ticker: 'OTHER-MARKET' }]).recent_fills[0]);
  assert.equal(mapFill({ ...conflictingFill, side: 'no' }).ticker, '');
});

test('matching ticker aliases and the single market_ticker form retain safe order reconciliation', () => {
  for (const identity of [
    { ticker: 'KXTEST-EXIT', market_ticker: 'KXTEST-EXIT' },
    { ticker: undefined, market_ticker: 'KXTEST-EXIT' },
  ]) {
    const fill = exitPortfolio([{ ...originalExitOrder, ...identity }], { ...inconsistentExit, ...identity }).recent_fills[0];
    assert.equal(fill.ticker, 'KXTEST-EXIT');
    assert.equal(fill.side, 'no');
    assert.equal(fill.net_proceeds, '6.3600');
  }
});
