import { holdingBasis, type SettlementInput } from './holdingMath.ts';

export type ScenarioRow = {
  position: SettlementInput & { ticker: string };
  /** Verified exhaustive partition, including every bracket we don't own. */
  group?: { event: string; outcomes: string[] };
  closed: boolean;
  /** Direct sale at the observed depth. Proceeds are already net of fee. */
  sale?: { quantity: number; proceeds: number; fee: number };
};

export type ScenarioRange = {
  worst: number; best: number; proceeds: number; fees: number;
  pending: number; bestIfPendingLose: number | null;
};

const identifier = (s: string) => typeof s === 'string' && /^[A-Z0-9][A-Z0-9_.-]{0,127}$/.test(s);
function units(value: number | null, scale: number) {
  if (value == null || !Number.isFinite(value)) return NaN;
  const n = Math.round(value * scale);
  return Number.isSafeInteger(n) && Math.abs(value * scale - n) < 1e-6 ? n : NaN;
}

// Normal $1 binary settlement. Add extrema across independent events, never
// across individual brackets in the same event. No forecast is needed.
export function scenarioRange(rows: ScenarioRow[], now: number): ScenarioRange | null {
  if (!Array.isArray(rows) || !rows.length) return null;
  const seen = new Set<string>();
  const membership = new Map<string, string>();
  const events = new Map<string, Map<string, { payout: number; pendingWins: boolean }>>();
  let basis = 0, proceeds = 0, fees = 0, pending = 0, bound = 0;
  for (const row of rows) {
    if (!row?.position || typeof row.closed !== 'boolean') return null;
    const { position: p, group, sale, closed } = row;
    if (!identifier(p.ticker) || seen.has(p.ticker)) return null;
    seen.add(p.ticker);
    const { loss } = holdingBasis(p, now);
    const held = units(p.contracts, 100);
    if (loss === null || !(held > 0) ||
        ![p.cost, p.fees, p.realizedPnl].every(n => Number.isFinite(units(n, 10000)))) return null;
    // All balances in $0.0001, fees in microdollars for fractional fills.
    basis += loss;
    bound += Math.abs(loss) + held * 100;
    if (!Number.isSafeInteger(bound)) return null;
    if (closed) pending++;
    let remaining = held;
    if (sale !== undefined) {
      if (closed || !sale) return null;
      const qty = units(sale.quantity, 100), net = units(sale.proceeds, 10000), fee = units(sale.fee, 1e6);
      const gross = net * 100 + fee;
      if (!(qty > 0 && qty <= held && net >= 0 && fee >= 0 && gross > 0 && gross < qty * 10000)
          || !Number.isSafeInteger(gross)) return null;
      remaining -= qty;
      proceeds += net;
      fees += fee;
      if (!Number.isSafeInteger(fees)) return null;
    }

    // Standalone markets have two possible winners, the held ticker or an
    // unnamed alternative. A group must agree on every named outcome.
    if (group !== undefined && (!group || !identifier(group.event) || !Array.isArray(group.outcomes) ||
        group.outcomes.length < 2 || !group.outcomes.includes(p.ticker) ||
        !Array.from(group.outcomes).every(t => identifier(t) && t.startsWith(group.event + '-')))) return null;
    const key = group ? group.event : '#' + p.ticker;
    const outcomes = group?.outcomes ?? [p.ticker, ''];
    if (new Set(outcomes).size !== outcomes.length) return null;
    if (!events.has(key)) {
      for (const ticker of outcomes) {
        if (!ticker) continue;
        if (membership.has(ticker)) return null;
        membership.set(ticker, key);
      }
      events.set(key, new Map(outcomes.map(t => [t, { payout: 0, pendingWins: false }])));
    }
    const event = events.get(key)!;
    if (event.size !== outcomes.length || outcomes.some(t => !event.has(t))) return null;
    for (const [winner, outcome] of event) {
      if ((p.side === 'Yes') !== (winner === p.ticker)) continue;
      outcome.payout += remaining * 100;
      if (closed) outcome.pendingWins = true;
    }
  }

  let worst = basis + proceeds, best = worst, conditional = worst;
  for (const event of events.values()) {
    let min = Infinity, max = -Infinity, ifPendingLose = -Infinity;
    for (const { payout, pendingWins } of event.values()) {
      min = Math.min(min, payout);
      max = Math.max(max, payout);
      if (!pendingWins) ifPendingLose = Math.max(ifPendingLose, payout);
    }
    worst += min;
    best += max;
    conditional += ifPendingLose;
  }
  return { worst: worst / 10000, best: best / 10000, proceeds: proceeds / 10000,
    fees: fees / 1e6, pending, bestIfPendingLose: pending && Number.isFinite(conditional) ? conditional / 10000 : null };
}
