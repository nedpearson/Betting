import seed from '../forwardSummary.json';

export const day = 86_400_000;
export const models = {
  prior: 'Previous model', raw: 'New model', blend: 'New + market',
  priorBlend: 'Previous + market', rolling: 'Rolling adjustment', market: 'Market midpoint',
};
export type Domain = 'btc' | 'weather';
type Variant = keyof typeof models;
type Paper = { observed: number; supported: number; trades: number; wins: number; net: number; netWithHalfCentSlippage: number };
type Score = { accuracy: number; brier: number; logLoss: number; paper: Paper | null };
export type Counts = { recorded: number; settled: number; pending: number; missed: number };
export type Group = Counts & {
  scores: Partial<Record<Variant, Score>> | null;
};
export type Summary = { version: 1; start: string; end: string; updated: string; btc: Group; weather: Group; comparison?: Comparison };

export const variants = (domain: Domain) => (Object.keys(models) as Variant[]).filter(k => domain === 'weather' || k !== 'rolling');
const count = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const unit = (n: unknown) => typeof n === 'number' && n >= 0 && n <= 1;
export function timestamp(s: unknown) {
  if (typeof s !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{3})?Z$/.test(s)) return NaN;
  const ms = Date.parse(s);
  const canonical = s.includes('.') ? s : s.slice(0, -1) + '.000Z';
  return Number.isFinite(ms) && new Date(ms).toISOString() === canonical ? ms : NaN;
}

export function validScore(s: Score, n: number, model: Variant | 'winner') {
  if (!s || !unit(s.accuracy) || !unit(s.brier) || !Number.isFinite(s.logLoss) || s.logLoss < 0) return false;
  const p = s.paper;
  if (model === 'market') return p === null;
  return !!p && count(p.trades) && p.trades <= n && count(p.wins) && p.wins <= p.trades
    && count(p.observed) && p.observed <= p.trades && count(p.supported) && p.supported <= p.observed
    && Number.isFinite(p.net) && p.net <= p.wins && p.net >= p.wins - 1.02 * p.trades
    && Number.isFinite(p.netWithHalfCentSlippage)
    && Math.abs(p.net - p.trades * 0.005 - p.netWithHalfCentSlippage) <= 0.000001;
}
function validCounts(g: Counts) {
  return !!g && [g.recorded, g.settled, g.pending, g.missed].every(count) && g.pending + g.settled === g.recorded;
}

function validGroup(g: Group, domain: Domain) {
  if (!validCounts(g)) return false;
  if (!g.settled) return g.scores === null;
  const keys = variants(domain), scores = g.scores;
  return !!scores && Object.keys(scores).length === keys.length && keys.every(k => validScore(scores[k]!, g.settled, k));
}

// Only this test window may replace the bundled snapshot. The collection deadline
// is separate from the last settlement, which can legitimately arrive later.
export function validSummary(data: unknown): data is Summary {
  const s = data as Summary;
  if (!s || s.version !== 1 || s.start !== seed.start || s.end !== seed.end) return false;
  const start = timestamp(s.start), end = timestamp(s.end), at = timestamp(s.updated);
  return end - start === 30 * day && at >= timestamp(seed.updated) && at <= Date.now() + 300_000
    && at >= start && validGroup(s.btc, 'btc') && validGroup(s.weather, 'weather')
    && s.btc.recorded + s.btc.missed <= 720 && s.weather.recorded + s.weather.missed <= 120
    && (s.comparison === undefined || validComparison(s.comparison, s));
}

export const utc = (s: string) => s.slice(0, 16).replace('T', ' ');
export const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 3 });

export const strategies = ['prior', 'raw', 'winner'] as const;
export type Strategy = typeof strategies[number];
export const cities = ['nyc', 'mia', 'chi', 'lax'] as const;
type Profit = Paper & {
  yesTrades: number; noTrades: number; outlay: number;
  roi: number | null; winRate: number | null; maxDrawdown: number; curve: number[];
};
export type MatchedScore = Score & { paper: Profit };
export type MatchedGroup = Counts & { scores: Record<Strategy, MatchedScore> | null };
export type Comparison = {
  start: string; combined: MatchedGroup; btc: MatchedGroup; weather: MatchedGroup;
  cities: Record<typeof cities[number], MatchedGroup>;
};

// Published ratios use six decimal places. Only settled, one-contract trades
// contribute to outlay, cumulative profit and the win rate.
const near = (a: number, b: number) => Number.isFinite(a) && Math.abs(a - b) <= 0.000001;
function validProfit(p: Profit) {
  const net = p.netWithHalfCentSlippage;
  return count(p.yesTrades) && count(p.noTrades) && p.yesTrades + p.noTrades === p.trades
    && near(p.outlay, p.wins - net)
    && (p.trades ? p.outlay > 0 && near(p.winRate!, p.wins / p.trades) && near(p.roi!, net / p.outlay)
      : p.winRate === null && p.roi === null)
    && Number.isFinite(p.maxDrawdown) && p.maxDrawdown >= 0 && p.maxDrawdown <= p.outlay + 0.000001
    && Array.isArray(p.curve) && p.curve.length > 0 && p.curve.length <= 34
    && p.curve.every(n => Number.isFinite(n) && n >= -p.outlay - 0.000001 && n <= p.wins)
    && near(p.curve.at(-1)!, net);
}

function validMatchedGroup(g: MatchedGroup) {
  if (!validCounts(g)) return false;
  const scores = g.scores;
  if (!g.settled) return scores === null;
  return !!scores && Object.keys(scores).length === strategies.length && strategies.every(key =>
    validScore(scores[key], g.settled, key) && validProfit(scores[key].paper)
    && scores[key].paper.curve.length === scores.prior.paper.curve.length);
}

const counts = ['recorded', 'settled', 'missed', 'pending'] as const;
function totalsMatch(total: MatchedGroup, groups: MatchedGroup[]) {
  return counts.every(k => total[k] === groups.reduce((n, g) => n + g[k], 0)) && strategies.every(key => {
    const p = total.scores?.[key].paper;
    if (!p) return true;
    const parts = groups.flatMap(g => g.scores ? [g.scores[key].paper] : []);
    return (['yesTrades', 'noTrades', 'wins', 'observed', 'supported', 'outlay'] as const)
      .every(k => near(p[k], parts.reduce((n, row) => n + row[k], 0)))
      && parts.every(row => row.curve.length === p.curve.length)
      && p.curve.every((value, i) => near(value, parts.reduce((n, row) => n + row.curve[i], 0)));
  });
}

function validComparison(c: Comparison, summary: Summary) {
  if (!c?.cities || !validMatchedGroup(c.combined)) return false;
  const start = timestamp(c.start);
  const expected = (seed as Summary).comparison?.start;
  const stations = cities.map(k => c.cities[k]);
  return (!expected || c.start === expected) && start >= timestamp(summary.start) && start < timestamp(summary.end)
    && (start <= timestamp(summary.updated) || c.combined.recorded + c.combined.missed === 0)
    && (['btc', 'weather'] as const).every(k => validMatchedGroup(c[k]) && counts.every(n => c[k][n] <= summary[k][n]))
    && stations.every(g => validMatchedGroup(g) && g.recorded + g.missed <= 30)
    && totalsMatch(c.weather, stations) && totalsMatch(c.combined, [c.btc, c.weather]);
}

export async function fetchForwardSummary(signal:AbortSignal) {
  const source = 'https://raw.githubusercontent.com/nedpearson/Betting/research-results/forward/summary.json';
  const response = await fetch(source, {
    credentials:'omit', referrerPolicy:'no-referrer', cache:'no-store', redirect:'error', signal,
  });
  if (!response.ok || Number(response.headers.get('content-length')) > 65536) throw Error();
  const raw = await response.text();
  if (raw.length > 65536) throw Error();
  const summary: unknown = JSON.parse(raw);
  if (!validSummary(summary)) throw Error();
  return summary;
}

// This is a diagnostic for the public paper journal. Even a clean short
// sample cannot authorize a private intraday model or alter weatherApproved.
export function weatherEvidence(summary: Summary) {
  const {scores, settled} = summary.weather;
  if (!scores?.market || !settled) return null;
  const benchmark = scores.market.brier;
  const models = variants('weather').filter(k=>k!=='market').map(key=>scores[key]!);
  const traded = models.filter(score=>score.paper?.trades);
  return {
    settled, tested:models.length, traded:traded.length,
    losses:traded.filter(score=>score.paper!.netWithHalfCentSlippage < 0).length,
    better:models.filter(score=>score.brier < benchmark).length,
    winner:summary.comparison?.weather.scores?.winner.paper,
  };
}
