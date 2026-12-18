// Prospective paper comparison only. The original study continues on its own clock.
import { evaluateBtcProbability } from '../api/_eval.ts';
import { forecast, paper } from './astra-backtest.mjs';
import { supportedFill } from './forward-depth.mjs';

export const winnerStart = Date.parse('2026-12-18T02:55:00Z');
const day = 86_400_000;
const rounded = value => Number(value.toFixed(6));
const price = (row, side) => side === 'yes' ? row.yesAsk : Number((1 - row.yesBid).toFixed(4));

// Use the same ticker as the two controls. A tie means abstain. The weather
// entry has already passed the rolling model's day-ahead price checks.
export function winnerSide({ probs, sides, yesBid, yesAsk }) {
  const weather = 'rolling' in probs;
  const p = weather ? probs.rolling : probs.prior;
  if (!Number.isFinite(p) || p < 0 || p > 1 || p === 0.5 ||
      !(0 < yesBid && yesBid < yesAsk && yesAsk < 1)) return null;
  const side = p > 0.5 ? 'yes' : 'no';
  if (weather) return sides.rolling === side ? side : null;
  const probability = side === 'yes' ? p : 1 - p;
  const ask = price({ yesBid, yesAsk }, side);
  return evaluateBtcProbability(probability, ask).recommendedContracts ? side : null;
}

// Keep the legacy score fields identical. Only the matched comparison asks
// for the additional statistics, using the same one-contract fill arithmetic.
export function score(rows, key, days = 0) {
  const { accuracy, brier, logLoss } = forecast(rows, r => r.probs[key]);
  if (key === 'market') return { accuracy, brier, logLoss, paper: null };
  const orders = rows.filter(r => r.sides[key]).map(r => ({ ...r, side: r.sides[key], quantity: 1 }));
  const { trades, wins, net, netWithHalfCentSlippage } = paper(orders);
  const supported = orders.filter(r => supportedFill(r.depth, r.side, price(r, r.side))).length;
  const observed = orders.filter(r => r.depth != null).length;
  const result = { trades, wins, net, netWithHalfCentSlippage, supported, observed };
  if (days) {
    // Results arrive in journal order. Compute the true intraday peak-to-trough
    // drawdown before reducing the chart to one point per 24-hour period.
    const curve = Array(days).fill(0);
    let balance = 0, peak = 0, maxDrawdown = 0;
    for (const order of orders) {
      const gain = paper([order]).netWithHalfCentSlippage;
      balance = rounded(balance + gain);
      peak = Math.max(peak, balance);
      maxDrawdown = Math.max(maxDrawdown, rounded(peak - balance));
      curve[order.day] += gain;
    }
    for (let i = 0; i < days; i++) curve[i] = rounded(curve[i] + (curve[i-1] ?? 0));
    const yesTrades = orders.filter(r => r.side === 'yes').length;
    // Each win pays $1, so payout less net is all-in expenditure.
    const outlay = rounded(wins - netWithHalfCentSlippage);
    Object.assign(result, {
      yesTrades, noTrades: trades - yesTrades, outlay,
      roi: outlay ? rounded(netWithHalfCentSlippage / outlay) : null,
      winRate: trades ? rounded(wins / trades) : null,
      maxDrawdown, curve,
    });
  }
  return { accuracy, brier, logLoss, paper: result };
}

// Only called with the validated, append-only journal. Use the slot time for
// membership and the result's recording time for realised profit. A late
// settlement for a pre-launch forecast cannot enter the matched cohort.
export function comparison(records, now) {
  const days = Math.max(0, Math.floor((now - winnerStart) / day) + 1);
  const entries = new Map(), settled = [];
  for (const record of records) {
    const [station, cutoff] = record.id.split('/');
    if (Date.parse(cutoff) < winnerStart || Date.parse(record.recordedAt) > now) continue;
    if (record.type === 'result') {
      const entry = entries.get(record.id);
      const index = Math.floor((Date.parse(record.recordedAt) - winnerStart) / day);
      settled.push({ ...entry, day: index, outcome: record.label.outcome });
    } else {
      entries.set(record.id, { ...record, station });
    }
  }
  function group(include) {
    const all = [...entries.values()].filter(include);
    const rows = settled.filter(include);
    const recorded = all.filter(r => r.type === 'forecast').length;
    const scores = rows.length ? Object.fromEntries(
      ['prior', 'raw', 'winner'].map(k => [k, score(rows, k, days)])
    ) : null;
    return { recorded, settled: rows.length, pending: recorded - rows.length,
      missed: all.length - recorded, scores };
  }
  return {
    start: new Date(winnerStart).toISOString(),
    combined: group(() => true),
    btc: group(r => r.station === 'btc'),
    weather: group(r => r.station !== 'btc'),
    cities: Object.fromEntries(['nyc', 'mia', 'chi', 'lax'].map(city =>
      [city, group(r => r.station === city)])),
  };
}
