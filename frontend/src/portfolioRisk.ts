import type { PortfolioSummary } from './types';

// Kalshi reports exposure in USD to four places. Keep matching and aggregation
// in integer units. Do not subtract lifetime fees or mark an open lot to zero.
function units(value: unknown) {
  if (typeof value !== 'string' || !/^\d+(?:\.\d{1,4})?$/.test(value)) return NaN;
  const [whole, fraction = ''] = value.split('.');
  const n = Number(whole + fraction.padEnd(4, '0'));
  return Number.isSafeInteger(n) ? n : NaN;
}

export function positionRisk(account: PortfolioSummary, now: number) {
  const verified = account.verified_at;
  const age = verified && /(Z|[+-]\d\d:\d\d)$/.test(verified) ? now - Date.parse(verified) : NaN;
  if (account.status !== 'verified_live' || account.positions_complete !== true || !(age >= 0 && age < 90000)
    || !Array.isArray(account.positions) || account.positions.length !== account.open_positions_count) return null;
  const seen = new Set<string>();
  const groups = new Map<string, { event: string; cost: number; count: number; no: number; largestNo: number }>();
  let gross = 0;
  for (const p of account.positions) {
    if (!p || typeof p.ticker !== 'string' || !/^[A-Z0-9][A-Z0-9.-]*$/.test(p.ticker) || seen.has(p.ticker)
      || p.cost_basis_excludes_fees !== true || typeof p.side !== 'string' || !/^(yes|no)$/i.test(p.side)) return null;
    seen.add(p.ticker);
    const cost = units(p.cost_basis), q = units(p.contracts);
    if (!(q > 0 && cost >= 0 && cost <= q)) return null;
    gross += cost;
    // Only the six mapped, mutually exclusive daily high ladders are grouped.
    // Unmapped instruments get no hedge credit.
    const event = /^(KXHIGH(?:MIA|CHI|NY|LAX|DEN|AUS)-\d{2}[A-Z]{3}\d{2})-[BT]-?\d+(?:\.\d+)?$/.exec(p.ticker)?.[1] ?? p.ticker;
    const group = groups.get(event) ?? { event, cost: 0, count: 0, no: 0, largestNo: 0 };
    group.cost += cost;
    group.count++;
    if (p.side.toLowerCase() === 'no') {
      group.no += q;
      group.largestNo = Math.max(group.largestNo, q);
    }
    if (!Number.isSafeInteger(group.no)) return null;
    groups.set(event, group);
  }
  if (!Number.isSafeInteger(gross) || gross !== units(account.total_cost_basis)) return null;
  const clusters = [...groups.values()].sort((a, b) => b.cost - a.cost).map(g => ({
    event: g.event, cost: g.cost / 10000, share: gross > 0 ? g.cost / gross : null, count: g.count,
    // At most one held NO loses under ordinary single-bracket settlement.
    // Assume no YES pays, including where holdings may cover the full ladder.
    lossBound: Math.max(0, g.cost - (g.no - g.largestNo)) / 10000,
  }));
  return { gross: gross / 10000, clusters };
}
