import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const bundled = await build({ entryPoints: [fileURLToPath(new URL('./src/components/portfolioDisplay.ts', import.meta.url))], bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent' });
const { exchangeBalanceDollars, holdingDisplay, portfolioMoney, portfolioCount, portfolioTimestamp, portfolioDate, transactionLabel } = await import('data:text/javascript;base64,' + Buffer.from(bundled.outputFiles[0].text).toString('base64'));

test('cards use the matching market name and close time, never a title or date invented from a ticker', () => {
  const holding = { ticker: 'KXHIGHTEST-26DEC14-B76', side: 'YES', contracts: '3.00', exposure_dollars: '1.20' };
  const missing = holdingDisplay(holding);
  assert.equal(missing.title, holding.ticker);
  assert.equal(missing.closeTime, null);
  const market = { ticker: holding.ticker, title: 'Will Chicago reach 50°F?', yes_sub_title: '50° or higher', status: 'active', close_time: '2026-12-15T04:00:00Z' };
  const named = holdingDisplay(holding, [market]);
  assert.equal(named.title, market.title);
  assert.equal(named.closeTime.toISOString(), market.close_time.replace('Z', '.000Z'));
  assert.equal(named.cost, 1.2);
  assert.equal(named.payout, 3);
});

test('legacy signed NO holdings are readable without a negative contract count or payout', () => {
  const display = holdingDisplay({ ticker: 'NO-HOLDING', side: 'yes', contracts: '-7.50', cost_basis: '2.25', max_payout: '-7.50' });
  assert.equal(display.side, 'No');
  assert.equal(display.contracts, 7.5);
  assert.equal(display.payout, 7.5);
  assert.equal(portfolioCount(display.contracts), '7.5');
});

test('missing financial values remain unavailable while true zero and subcent values remain visible', () => {
  for (const value of [undefined, null, '', ' ', 'oops', '4invalid', NaN]) assert.equal(portfolioMoney(value), 'Unavailable');
  assert.equal(portfolioMoney('0'), '$0.00');
  assert.equal(portfolioMoney('0.0001'), '$0.0001');
  const absent = holdingDisplay({ ticker: 'UNKNOWN' });
  assert.equal(absent.cost, null);
  assert.equal(absent.contracts, null);
  assert.equal(absent.payout, null);
  assert.equal(absent.currentValue, null);
});

test('zero placeholder P&L is not shown without a source valuation; real supplied P&L is preserved', () => {
  const source = { ticker: 'PNL', side: 'yes', contracts: '5', cost_basis: '2.00', unrealized_pnl: '0.00' };
  assert.equal(holdingDisplay(source).unrealizedPnl, null);
  const valued = holdingDisplay({ ...source, current_value: '2.50', unrealized_pnl: '0.50' });
  assert.equal(valued.currentValue, 2.5);
  assert.equal(valued.unrealizedPnl, 0.5);
});

test('missing or invalid timestamps never become just now; seconds and milliseconds represent the same time', () => {
  for (const value of [undefined, null, '', 'not-a-date']) assert.equal(portfolioTimestamp(value), 'Unavailable');
  assert.equal(portfolioDate(1797274500).toISOString(), portfolioDate(1797274500000).toISOString());
});

test('trade text preserves a real sale or canonical direction without fabricating BUY/YES', () => {
  assert.equal(transactionLabel({ action: 'sell', side: 'no', outcome_side: 'yes' }), 'Sold No');
  assert.equal(transactionLabel({ outcome_side: 'no' }), 'Trade toward No');
  assert.equal(transactionLabel({}), 'Trade details unavailable');
});


test('settings balance fallback uses exact source dollars instead of rounded wrapper values', () => {
  const balance = { balance: 13725, balance_dollars: '137.2501', portfolio_value: 0, portfolio_value_dollars: '0.0040' };
  assert.equal(portfolioMoney(exchangeBalanceDollars(balance, 'balance')), '$137.2501');
  assert.equal(portfolioMoney(exchangeBalanceDollars(balance, 'portfolio_value')), '$0.004');
  assert.equal(exchangeBalanceDollars({ balance: 0 }, 'balance'), 0);
  assert.equal(exchangeBalanceDollars({ balance: 125 }, 'balance'), 1.25);
  for (const value of [undefined, null, {}, { balance_dollars: '' }, { balance_dollars: 'bad', balance: 100 }, { balance: -1 }]) {
    assert.equal(exchangeBalanceDollars(value, 'balance'), null);
  }
});
