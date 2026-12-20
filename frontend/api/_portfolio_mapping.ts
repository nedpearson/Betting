/**
 * Read-only normalization of Kalshi account responses. Field semantics:
 * https://docs.kalshi.com/api-reference/portfolio/get-positions
 * https://docs.kalshi.com/api-reference/portfolio/get-balance
 * https://docs.kalshi.com/api-reference/portfolio/get-fills
 * https://docs.kalshi.com/api-reference/orders/get-orders
 * https://docs.kalshi.com/getting_started/order_direction
 */
type Row = Record<string, any>;

export function accountNumber(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim())) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function amount(value: number | null, places = 4): string | null {
  return value === null ? null : value.toFixed(places);
}

function fixedOrLegacy(row: Row, fixed: string, legacy: string, divisor = 1): number | null {
  // A present but malformed modern field must not silently become a legacy zero.
  if (row[fixed] !== undefined && row[fixed] !== null) return accountNumber(row[fixed]);
  const n = accountNumber(row[legacy]);
  return n === null ? null : n / divisor;
}

function dollars(row: Row, fixed: string, cents: string): number | null {
  return fixedOrLegacy(row, fixed, cents, 100);
}

function side(value: unknown): 'yes' | 'no' | null {
  return value === 'yes' || value === 'no' ? value : null;
}

function action(value: unknown): 'buy' | 'sell' | null {
  return value === 'buy' || value === 'sell' ? value : null;
}

function legacyDirection(row: Row): 'yes' | 'no' | null {
  const leg = side(row.side);
  const tradeAction = action(row.action);
  if (!leg || !tradeAction) return null;
  return tradeAction === 'buy' ? leg : leg === 'yes' ? 'no' : 'yes';
}

function direction(row: Row): 'yes' | 'no' | null {
  const canonical = side(row.outcome_side);
  const book = row.book_side === 'bid' ? 'yes' : row.book_side === 'ask' ? 'no' : null;
  if ((row.outcome_side != null && !canonical) || (row.book_side != null && !book)
    || (canonical && book && canonical !== book)) return null;
  return canonical ?? book ?? legacyDirection(row);
}

function legPrice(row: Row, leg: 'yes' | 'no' | null): number | null {
  if (!leg) return null;
  const price = dollars(row, `${leg}_price_dollars`, `${leg}_price`);
  return price !== null && price >= 0 && price <= 1 ? price : null;
}

function tickerAliasConflict(row: Row): boolean {
  return (row.ticker != null && typeof row.ticker !== 'string')
    || (row.market_ticker != null && typeof row.market_ticker !== 'string')
    || (row.ticker != null && row.market_ticker != null && row.ticker !== row.market_ticker);
}

function ticker(row: Row): string {
  if (tickerAliasConflict(row)) return '';
  return typeof row.ticker === 'string' ? row.ticker : typeof row.market_ticker === 'string' ? row.market_ticker : '';
}

function tradeTerms(row: Row) {
  const leg = side(row.side);
  const tradeAction = action(row.action);
  // Canonical exposure can disagree with deprecated fill action/side fields.
  // Exposure alone cannot establish which leg was bought or sold for cash.
  const verified = !tickerAliasConflict(row) && leg !== null && tradeAction !== null && direction(row) === legacyDirection(row);
  return { leg: verified ? leg : null, action: verified ? tradeAction : null };
}

function fillTerms(row: Row, order: Row | null | undefined) {
  if (order === undefined) return tradeTerms(row);
  const unknown = { leg: null, action: null };
  if (!order || typeof row.order_id !== 'string' || !row.order_id
    || row.order_id !== order.order_id || !ticker(row) || ticker(row) !== ticker(order)) return unknown;
  const terms = tradeTerms(order);
  const exposure = direction(row);
  if (!terms.leg || !terms.action || !exposure || exposure !== direction(order)
    || (action(row.action) && action(row.action) !== terms.action)) return unknown;
  return terms;
}

function transaction(row: Row, terms = tradeTerms(row)) {
  const { leg, action } = terms;
  const price = legPrice(row, leg);
  return {
    ticker: ticker(row),
    side: leg,
    action,
    outcome_side: direction(row),
    price: amount(price),
    price_cents: price === null ? null : `${(price * 100).toFixed(2)}¢`,
    yes_price: amount(legPrice(row, 'yes')),
    no_price: amount(legPrice(row, 'no')),
    created_time: typeof row.created_time === 'string' ? row.created_time : null,
  };
}

export function mapPosition(row: Row) {
  const signed = fixedOrLegacy(row, 'position_fp', 'position');
  const count = signed === null ? null : Math.abs(signed);
  const cost = dollars(row, 'market_exposure_dollars', 'market_exposure');
  const average = count !== null && count > 0 && cost !== null ? cost / count : null;
  return {
    ticker: typeof row.ticker === 'string' ? row.ticker : '',
    side: signed === null || signed === 0 ? 'unknown' : signed < 0 ? 'no' : 'yes',
    contracts: amount(count, 2),
    avg_entry: amount(average),
    avg_entry_cents: average === null ? null : `${(average * 100).toFixed(2)}¢`,
    cost_basis: amount(cost),
    cost_basis_excludes_fees: true,
    current_mid: null,
    current_value: null,
    unrealized_pnl: null,
    realized_pnl: amount(dollars(row, 'realized_pnl_dollars', 'realized_pnl')),
    fees_paid: amount(dollars(row, 'fees_paid_dollars', 'fees_paid')),
    // Binary contracts pay $1 per winning contract; this is conditional, not profit.
    max_payout: amount(count),
    potential_profit: null,
    last_updated: typeof row.last_updated_ts === 'string' || typeof row.last_updated_ts === 'number' ? row.last_updated_ts : null,
  };
}

export function mapOrder(row: Row) {
  const base = transaction(row);
  const initial = fixedOrLegacy(row, 'initial_count_fp', 'initial_count');
  const remaining = fixedOrLegacy(row, 'remaining_count_fp', 'remaining_count');
  const filled = fixedOrLegacy(row, 'fill_count_fp', 'fill_count');
  const count = initial ?? fixedOrLegacy(row, 'count_fp', 'count');
  return {
    ...base,
    order_id: row.order_id,
    status: typeof row.status === 'string' ? row.status : null,
    contracts: amount(count !== null && count >= 0 ? count : null, 2),
    remaining_contracts: amount(remaining !== null && remaining >= 0 ? remaining : null, 2),
    filled_contracts: amount(filled !== null && filled >= 0 ? filled : null, 2),
  };
}

function mappedFill(row: Row, matchingOrder?: Row | null) {
  const base = transaction(row, fillTerms(row, matchingOrder));
  const countValue = fixedOrLegacy(row, 'count_fp', 'count');
  const count = countValue !== null && countValue >= 0 ? countValue : null;
  const price = accountNumber(base.price);
  const fee = accountNumber(row.fee_cost); // Documented in dollars, not cents.
  const gross = count !== null && price !== null ? count * price : null;
  const debit = base.action === 'buy' && gross !== null && fee !== null ? gross + fee : null;
  const proceeds = base.action === 'sell' && gross !== null && fee !== null ? gross - fee : null;
  return {
    ...base,
    fill_id: row.fill_id ?? row.trade_id,
    order_id: row.order_id,
    trade_id: row.trade_id,
    contracts: amount(count, 2),
    fee: amount(fee),
    gross_amount: amount(gross),
    total_cost: amount(debit),
    net_proceeds: amount(proceeds),
    cash_flow: amount(debit !== null ? -debit : proceeds),
  };
}

export function mapFill(row: Row) {
  return mappedFill(row);
}

export function mapPortfolio(balance: Row, holdings: Row, orderPage: Row, fillPage: Row, checkedAt: string) {
  const cash = dollars(balance, 'balance_dollars', 'balance');
  const value = dollars(balance, 'portfolio_value_dollars', 'portfolio_value');
  if (cash === null || value === null || !Array.isArray(holdings.market_positions)
    || !Array.isArray(orderPage.orders) || !Array.isArray(fillPage.fills)) return null;
  if (![...holdings.market_positions, ...orderPage.orders, ...fillPage.fills]
    .every(row => row !== null && typeof row === 'object' && !Array.isArray(row))) return null;

  const positions = holdings.market_positions.map(mapPosition).filter((p: ReturnType<typeof mapPosition>) => accountNumber(p.contracts) !== 0);
  const complete = !holdings.cursor && positions.every((p: ReturnType<typeof mapPosition>) => p.contracts !== null && p.ticker !== '');
  const costs = positions.map((p: ReturnType<typeof mapPosition>) => accountNumber(p.cost_basis));
  const costTotal = complete && costs.every((n: number | null) => n !== null)
    ? costs.reduce((sum: number, n: number) => sum + n, 0) : null;
  const orders = orderPage.orders.map(mapOrder);
  const ordersById = new Map<string, Row | null>();
  for (const order of orderPage.orders) {
    if (typeof order.order_id !== 'string' || !order.order_id) continue;
    // Duplicate IDs cannot provide an unambiguous original order.
    ordersById.set(order.order_id, ordersById.has(order.order_id) ? null : order);
  }
  const fills = fillPage.fills.map((fill: Row) => mappedFill(fill, ordersById.get(fill.order_id)));
  const sourceTime = accountNumber(balance.updated_ts);
  return {
    available_cash: amount(cash),
    portfolio_value: amount(value),
    total_equity: amount(cash + value),
    total_cost_basis: amount(costTotal),
    // These endpoints do not establish initial bankroll, drawdown, or account-wide P&L.
    starting_bankroll: null,
    total_open_risk: null,
    unrealized_pnl: null,
    realized_pnl: null,
    total_fees: null,
    drawdown_pct: null,
    open_positions_count: positions.length,
    positions,
    positions_complete: complete,
    resting_orders: orders.filter((order: ReturnType<typeof mapOrder>) => order.status === 'resting'),
    orders,
    orders_complete: !orderPage.cursor,
    recent_fills: fills,
    fills_complete: !fillPage.cursor,
    status: 'verified_live',
    verified_at: checkedAt,
    source_updated_ts: sourceTime !== null && sourceTime >= 0 ? sourceTime : null,
    mapping_version: 3,
  };
}
