// Render one validated forecast and, when available, its verified outcome.
// The caller handles transport and deduplication. Only public market data goes here.
import { paper } from './astra-backtest.mjs';
import { CITIES } from '../src/weatherOdds.ts';

const usd = new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', maximumFractionDigits: 6,
});
const stamp = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Chicago', month: 'short', day: 'numeric',
  hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
});
const time = date => stamp.format(new Date(date));
const signed = n => (n > 0 ? '+' : '') + usd.format(n);
const sideName = side => side === null ? 'skip' : side.toUpperCase();

function contract({ row, ticker }) {
  if (!row.features.city) {
    const { floor, cap } = row.ranges.find(r => r.ticker === ticker);
    return ['Bitcoin', usd.format(floor) + ' to ' + usd.format(cap)];
  }
  const city = CITIES[row.features.city].name;
  const { strike_type, floor_strike: lo, cap_strike: hi } = row.features.strike;
  const range = strike_type === 'less' ? 'below ' + hi : strike_type === 'greater' ?
    'above ' + lo : lo + ' to ' + hi;
  // The UTC cutoff date is the target climate date, even if it is still the
  // previous evening in Chicago. Keep it separate from notification times.
  return ['Weather', city + ' · ' + row.asOf.slice(0, 10) + ' high ' + range + '°F'];
}

export function paperMessage(entry, label = null) {
  const { ticker, probs, sides, row } = entry;
  if (!['yes', 'no'].includes(sides.winner)) throw Error('No Winner + value paper trade');
  if (label !== null && ![0, 1].includes(label.outcome)) throw Error('Invalid paper settlement');
  const [market, description] = contract(entry);
  const probability = sides.winner === 'yes' ? probs.winner : 1 - probs.winner;
  // Price and fee are independent of the outcome. Never expose simulated
  // profit for a pending trade.
  const trade = side => paper([{ ...entry, side, quantity: 1, outcome: label?.outcome ?? 0 }]);
  const winner = trade(sides.winner);
  const outlay = winner.cost + winner.fees + 0.005;
  const lines = [
    description,
    'Winner + value ' + sideName(sides.winner) + ' (' + (probability * 100).toFixed(2) + '%)',
    '1 contract ' + usd.format(winner.cost) + ' + ' + usd.format(winner.fees) +
      ' fee + $0.005 slippage = ' + usd.format(outlay),
  ];
  let title;
  if (label === null) {
    title = market + ' paper entry | Winner + value ' + sideName(sides.winner);
    lines.push('Current ' + sideName(sides.prior) + ' · Revised ' + sideName(sides.raw),
      'Entered ' + time(entry.recordedAt) + ' · Close ' + time(row.close), 'Profit pending');
  } else {
    const net = winner.netWithHalfCentSlippage;
    title = market + ' paper result | Winner + value ' + signed(net);
    const high = row.features.city ? ' · High ' + label.high + '°F' : '';
    lines.unshift('Settled ' + (label.outcome ? 'YES' : 'NO') + high + ' · ' + time(label.settledAt));
    lines.push('Net ' + signed(net));
    for (const [key, name] of [['prior', 'Current'], ['raw', 'Revised']]) {
      const other = trade(sides[key]).netWithHalfCentSlippage;
      const difference = Number((net - other).toFixed(6));
      const comparison = difference === 0 ? 'tied' :
        'Winner + value ' + usd.format(Math.abs(difference)) + (difference > 0 ? ' ahead' : ' behind');
      lines.push(name + ' ' + sideName(sides[key]) + ' ' + signed(other) + ' · ' + comparison);
    }
  }
  return { title, message: [...lines, ticker].join('\n') };
}
