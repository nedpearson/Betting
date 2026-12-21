// One contract, selected-side probabilities, USD per contract. Only an independent
// review can pin a model version, evidence digest, scope and limits here.
export type Approval = Readonly<{
  version: string; study: string; series: string; rules: string; fees: string;
  until: string; maxLoss: number; maxClusterLoss: number; maxAgeMs: number;
}>;
const approvals: readonly Approval[] = Object.freeze([]);
type Row = Record<string, unknown>;
const row = (x: unknown): x is Row => x !== null && typeof x === 'object' && !Array.isArray(x);
const numeric = (x: unknown) => typeof x === 'number' || (typeof x === 'string' && /^\d+(\.\d+)?$/.test(x))
  ? Number(x) : NaN;
const time = (x: unknown) => typeof x === 'string' && /T.*(Z|[+-]\d\d:\d\d)$/.test(x) ? Date.parse(x) : NaN;
const same = (x: number, y: number) => Math.abs(x - y) < 1e-8;

export function qualify(candidate: unknown, now = Date.now(), registry = approvals) {
  if (!row(candidate) || !row(candidate.validation) || candidate.validation.status !== 'validated'
    || typeof candidate.ticker !== 'string' || !/^[A-Z0-9]+-[A-Z0-9.-]+$/.test(candidate.ticker)) return null;
  const e = candidate.validation.evidence;
  if (!row(e) || !row(e.book) || !row(e.risk) || !row(e.costs)) return null;
  const { book, risk, costs } = e;
  const side = candidate.action === 'BUY_NO' ? 'NO' : candidate.action === 'BUY_YES' ? 'YES' : null;
  const series = candidate.ticker.split('-')[0];
  const approval = registry.find(a => a.version === candidate.model && a.series === series && a.study === e.study
    && a.rules === e.rules && a.fees === costs.schedule && time(a.until) > now);
  if (!approval || !side || side !== e.side || candidate.ticker !== e.ticker || candidate.ticker !== book.ticker
    || book.status !== 'active' || !(time(book.close) > now) || e.complete !== true || e.conflict !== false
    || e.settlement_verified !== true || typeof e.failure_mode !== 'string' || !e.failure_mode.trim()
    || typeof candidate.evidence_summary !== 'string' || !candidate.evidence_summary.trim()) return null;
  const quote = time(book.observed), decision = time(e.decision), source = time(e.source_as_of);
  if (!(source <= time(e.available) && time(e.available) <= decision && decision <= now
    && now - source < approval.maxAgeMs && quote <= decision && now - quote < 15000
    && time(risk.as_of) <= decision && now - time(risk.as_of) < 60000)) return null;
  const yes = numeric(book.yes_bid), no = numeric(book.no_bid);
  if (!(yes > 0 && no > 0 && yes + no < 1 && numeric(book.yes_size) > 0 && numeric(book.no_size) > 0)) return null;
  const size = numeric(side === 'YES' ? book.no_size : book.yes_size);
  const ask = numeric(candidate.entry_price), cap = numeric(candidate.max_entry_price);
  if (!(size >= 1 && ask > 0 && ask <= cap && cap < 1 && same(ask, 1 - (side === 'YES' ? no : yes))
    && numeric(candidate.recommended_contracts) === 1)) return null;
  const p = numeric(candidate.estimated_probability), lower = numeric(candidate.conservative_probability), upper = numeric(e.upper);
  const fee = numeric(costs.fee), slip = numeric(costs.slippage);
  if (!(lower >= 0 && lower < p && p < upper && upper <= 1 && costs.verified === true && fee >= 0 && slip >= 0)) return null;
  const cost = ask + fee + slip;
  const conservativeNet = lower - cost;
  if (!(conservativeNet > 1e-8 && same(conservativeNet, numeric(candidate.conservative_edge)))) return null;
  const total = numeric(risk.gross), cluster = numeric(risk.cluster);
  if (!(risk.complete === true && risk.pending_included === true && risk.fixed_size === true && risk.limit_breached === false
    && cluster >= 0 && total >= cluster && total + cost <= approval.maxLoss && cluster + cost <= approval.maxClusterLoss)) return null;
  return { side, lower, upper, chance: p, ask, fee, slip, cost, size, net: p - cost, conservativeNet,
    close: time(book.close), yesBid: yes, noBid: no,
    likelyWinner: p > 0.5, checked: new Date(quote).toISOString(), risk: e.failure_mode, study: approval.study };
}
