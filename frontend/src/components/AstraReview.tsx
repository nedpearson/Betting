import { useEffect, useRef, useState } from 'react';
import { ScanSearch } from 'lucide-react';
import { quoteNumber } from '../quoteMath';
import { isWeatherTicker } from '../weatheredge';
import type { Opportunity } from '../types';

type Input = {
  domain: 'btc' | 'market' | 'weather' | 'discussion' | 'calibration';
  evidence: string[];
  baseline?: number | null;
  yesBid?: number | null;
  yesAsk?: number | null;
};

const flags = {
  conflict: 'Conflicting evidence', gap: 'Required input missing',
  sensitive: 'Sensitive to measured conditions', clear: 'Usable for review with limitations',
};
type Review = {
  summary: string;
  flag: keyof typeof flags;
  challenge: string;
  checks: string[];
  sources: number[];
  limitations: string;
};

function validResponse(value: any, count: number): boolean {
  const r = value?.review;
  return value?.probability_weight === 0 && value.verified === false && value.model === 'gpt-6.3-astra'
    && r && typeof r.flag === 'string' && Object.hasOwn(flags, r.flag)
    && Array.isArray(r.checks) && r.checks.length >= 1 && r.checks.length <= 3
    && Array.isArray(r.sources) && r.sources.length >= 1 && new Set(r.sources).size === r.sources.length
    && [r.summary, r.challenge, r.limitations, ...r.checks].every(x => typeof x === 'string' && x.trim())
    && r.sources.every((i: number) => Number.isInteger(i) && i >= 1 && i <= count);
}

function reviewError(status: number, code: string) {
  if (status === 503) return 'Astra review is unavailable. Check the server configuration.';
  if (code === 'model_not_found') return 'This project cannot access Astra.';
  if (code === 'insufficient_quota') return 'API quota is unavailable. Check project billing.';
  if (code === 'rate_limited' || status === 429) return 'Astra is busy. Try again later.';
  return 'Astra could not review this snapshot. Try again later.';
}

function Inputs({ input, title }: { input: Input; title: string }) {
  const [open, setOpen] = useState(false);
  return <details onToggle={e => setOpen(e.currentTarget.open)} className="text-xs text-slate-400">
    <summary className="cursor-pointer">{title} · {input.evidence.length} {input.evidence.length === 1 ? 'source' : 'sources'}</summary>
    {open && <div className="mt-2 max-h-52 space-y-2 overflow-auto">
      <p>{input.domain} {input.baseline != null && ' · Model YES ' + (input.baseline * 100).toFixed(2) + '%'}
        {input.yesBid != null && ' · YES bid $' + input.yesBid}
        {input.yesAsk != null && ' · YES ask $' + input.yesAsk}</p>
      {input.evidence.map((item, i) => <p key={i} className="whitespace-pre-wrap">[{i + 1}] {item}</p>)}
    </div>}
  </details>;
}

// Snapshots can refresh while the request runs. Keep each review with its original
// sources and require another click before sending newer evidence.
export function AstraReview({ title, input }: { title: string; input: Input }) {
  const request = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ input: Input; review: Review; at: string } | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const evidence = input.evidence.filter(s => s?.trim()).slice(0, 6)
    .map(s => s.length > 1500 ? s.slice(0, 1480) + '… [truncated]' : s);
  if (!evidence.length) return null;
  const snapshot = { ...input, evidence };
  const changed = result && JSON.stringify(result.input) !== JSON.stringify(snapshot);

  async function run() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const at = new Date().toLocaleString();
    setBusy(true);
    setError('');
    setResult(null);
    try {
      const response = await fetch('/api/markets?view=astra', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
        signal: controller.signal, body: JSON.stringify(snapshot),
      });
      const data = await response.json();
      if (controller.signal.aborted) return;
      if (!response.ok) setError(reviewError(response.status, data?.code));
      else if (!validResponse(data, evidence.length)) setError('Unexpected Astra reply. Review withheld.');
      else setResult({ input: snapshot, review: data.review, at });
    } catch {
      if (!controller.signal.aborted) setError('Astra is unavailable. Try again later.');
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      request.current = null;
    }
  }

  const review = result?.review;
  return <section aria-label={'Astra · ' + title} className="my-3 space-y-2 rounded-xl border border-cyan-500/25 bg-cyan-950/15 p-4 text-sm text-slate-200 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h4 className="flex items-center gap-2 font-semibold text-cyan-200"><ScanSearch size={18}/>Astra · {title}</h4>
      <button type="button" disabled={busy} onClick={run} className="min-h-11 rounded-xl bg-cyan-400/10 px-4 font-semibold text-cyan-200 hover:bg-cyan-400/20 disabled:opacity-60">
        {busy ? 'Reviewing…' : result ? 'Review again' : 'Review with Astra'}
      </button>
    </div>
    <p className="text-xs leading-relaxed text-slate-400">Sends the inputs below to OpenAI on request. API charges may apply. Reviews never change odds or orders.</p>
    <Inputs title="Review inputs" input={snapshot}/>
    {error && <p role="alert" className="text-amber-200">{error}</p>}
    {result && review && <div role="status" className="space-y-2 border-t border-cyan-500/20 pt-3">
      <p className="text-xs text-slate-400">Snapshot from {result.at} · Unverified AI analysis</p>
      {changed && <><p className="text-xs text-amber-200">Inputs have changed. This review applies to the earlier snapshot.</p>
        <Inputs title="Earlier inputs" input={result.input}/></>}
      <strong className="block text-cyan-200">{flags[review.flag]}</strong>
      <p>{review.summary}</p>
      <p><strong>What could be wrong</strong> · {review.challenge}</p>
      {review.checks.length > 0 && <><strong className="block">What to verify</strong>
        <ul className="list-disc space-y-1 pl-5">{review.checks.map((check, i) => <li key={i}>{check}</li>)}</ul></>}
      <p className="text-xs text-slate-400">{review.limitations}</p>
      <p className="text-xs text-cyan-200">Sources cited · {review.sources.map(i => '[' + i + ']').join(' ') || 'None'}</p>
    </div>}
  </section>;
}

export function nwsEvidence(data: any): string[] {
  if (!data?.city?.station) return [];
  const { observation, forecast, discussion } = data;
  const periods = Array.isArray(forecast) ? forecast.filter(p => Number.isFinite(p?.temperature_f)) : [];
  return [
    'NWS station ' + data.city.station + ' · retrieved ' + data.retrieved
      + (Number.isFinite(observation?.temperature_f) ? ' · observed ' + observation.temperature_f + '°F at ' + observation.time : ' · observation unavailable'),
    periods.length ? 'NWS hourly forecast updated ' + (data.forecast_updated || 'at unknown time') + ' · '
      + periods.map(p => p.time + ' ' + p.temperature_f + '°F').join(', ') : '',
    discussion?.text ? 'NWS discussion issued ' + discussion.issued + ' · ' + discussion.text : '',
  ].filter(Boolean);
}

type Contract = {
  ticker: string; title: string; yes_sub_title?: string; close_time?: string;
  yes_bid?: string; yes_ask?: string; rules_primary?: string; rules_secondary?: string;
};
export function ContractAstra({ market, model, nws, odds }: {
  market: Contract; model?: Opportunity | null; nws?: any; odds?: any;
}) {
  const weather = isWeatherTicker(market.ticker);
  const btc = /^KXBTC/.test(market.ticker);
  const evidence = [
    ['Kalshi', market.ticker, market.title, market.yes_sub_title, market.close_time && 'Closes ' + market.close_time].filter(Boolean).join(' · '),
    [market.rules_primary, market.rules_secondary].filter(Boolean).join(' ') || 'No settlement rules available.',
  ];
  let baseline: number | null = null;
  // The public BTC engine reports a YES estimate. Never forward raw model
  // summaries, trade sizing, private readings or estimates derived from them.
  if (btc && model?.model === 'crypto_diffusion_v1' && model.action === 'BUY_YES') {
    baseline = quoteNumber(model.estimated_probability);
    evidence.push('BTC lognormal diffusion using Coinbase spot, 3.5% constant daily volatility and a five-minute minimum horizon.');
  }
  if (weather) {
    if (odds?.sources?.minutetemp === false) {
      const row = odds.contracts?.find((c: any) => c.ticker === market.ticker);
      if (Number.isFinite(row?.model_yes)) {
        baseline = row.model_yes;
        const peak = odds.model?.forecast;
        const blend = peak && [peak.mu, peak.sigma, peak.spread, peak.models].every(Number.isFinite)
          ? ` Forecast peak ${peak.mu.toFixed(1)}°F with σ ${peak.sigma.toFixed(1)}°F. Spread across ${peak.models} models is ${peak.spread.toFixed(1)}°F.`
          : '';
        evidence.push('Public daily high model · maximum of recorded high and forecast peak, rounded to whole °F. As of ' + odds.retrieved + '.' + blend);
      }
    }
    evidence.push(...nwsEvidence(nws));
  }
  return <AstraReview key={market.ticker} title="Contract risks" input={{
    domain: weather ? 'weather' : btc ? 'btc' : 'market', evidence,
    baseline, yesBid: quoteNumber(market.yes_bid), yesAsk: quoteNumber(market.yes_ask),
  }}/>;
}
