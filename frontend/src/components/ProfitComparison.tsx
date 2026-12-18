import { useState } from 'react';
import {
  cities, money, strategies, utc, type Comparison, type MatchedGroup, type MatchedScore,
} from './forwardScores';

const markets = { combined: 'Combined', btc: 'Bitcoin', weather: 'Weather' };
const names = { prior: 'Current', raw: 'Revised', winner: 'Winner + value' };
const colors = { prior: '#93c5fd', raw: '#c4b5fd', winner: '#6ee7b7' };
const stations = { nyc: 'New York', mia: 'Miami', chi: 'Chicago', lax: 'Los Angeles' };
const dash = '—';
const percent = (n: number | null) => n == null ? dash : (n * 100).toFixed(1) + '%';
const profitColor = (n: number) => n < 0 ? 'text-rose-300' : n > 0 ? 'text-emerald-300' : 'text-zinc-200';
const tableClass = 'w-full text-right text-xs tabular-nums sm:text-sm [&_td]:pl-2 [&_td]:whitespace-nowrap [&_th]:py-2 [&_th]:font-medium [&_th:first-child]:text-left [&_tbody_tr]:border-t [&_tbody_tr]:border-zinc-800';

function StrategyHead({ label }: { label: string }) {
  return <thead><tr>
    <th scope="col" className="w-[30%] text-zinc-400">{label}</th>
    {strategies.map(k => <th key={k} scope="col" className="w-[23%] pl-2" style={{ color: colors[k] }}>{names[k]}</th>)}
  </tr></thead>;
}

const metrics: [string, (s: MatchedScore) => string][] = [
  ['Cumulative profit', ({ paper: p }) => p.trades ? money.format(p.netWithHalfCentSlippage) : dash],
  ['ROI', ({ paper }) => percent(paper.roi)],
  ['Win rate', ({ paper }) => percent(paper.winRate)],
  ['Max drawdown', ({ paper }) => paper.trades ? money.format(paper.maxDrawdown) : dash],
  ['Wins / trades', ({ paper: p }) => p.wins + ' / ' + p.trades],
  ['YES / NO', ({ paper: p }) => p.yesTrades + ' / ' + p.noTrades],
  ['Forecast accuracy', score => percent(score.accuracy)],
  ['Book support', ({ paper: p }) => p.observed ? p.supported + ' / ' + p.observed : dash],
  ['Outlay', ({ paper }) => paper.trades ? money.format(paper.outlay) : dash],
];

function Performance({ scores }: { scores: MatchedGroup['scores'] }) {
  return <div className="overflow-x-auto">
    <table aria-label="Paper strategy metrics" className={tableClass}>
      <StrategyHead label="Metric"/>
      <tbody>{(scores ? metrics : metrics.slice(0, 4)).map(([label, format], i) =>
        <tr key={label} className={i === 0 ? 'bg-white/[.025] font-semibold' : 'text-zinc-200'}>
          <th scope="row" className={i === 0 ? 'text-white' : 'text-zinc-400'}>{label}</th>
          {strategies.map(k => <td key={k} className={i === 0 && scores ? profitColor(scores[k].paper.netWithHalfCentSlippage) : ''}>
            {scores ? format(scores[k]) : dash}
          </td>)}
        </tr>)}</tbody>
    </table>
  </div>;
}

function CityProfit({ groups }: { groups: Comparison['cities'] }) {
  return <section aria-label="City breakdown" className="border-t border-zinc-800 pt-3">
    <h5 className="font-medium text-white">Weather profit by city</h5>
    <p className="mt-1 text-xs text-zinc-400">Each station shows net profit above wins and total trades.</p>
    <div className="overflow-x-auto">
      <table aria-label="Weather profit by city" className={tableClass}>
        <StrategyHead label="City"/>
        <tbody>{cities.map(city => {
          const { scores, settled, pending } = groups[city];
          return <tr key={city}>
            <th scope="row" className="pr-1 text-zinc-200">{stations[city]}
              <span className="block text-xs font-normal text-zinc-400">{settled} settled{pending > 0 && ' · ' + pending + ' pending'}</span>
            </th>
            {strategies.map(k => {
              const p = scores?.[k].paper;
              return <td key={k} className={p?.trades ? profitColor(p.netWithHalfCentSlippage) : 'text-zinc-500'}>
                {p?.trades ? money.format(p.netWithHalfCentSlippage) : dash}
                {p && <span className="block text-xs text-zinc-400">{p.wins} / {p.trades}</span>}
              </td>;
            })}
          </tr>;
        })}</tbody>
      </table>
    </div>
  </section>;
}

function ProfitChart({ scores }: { scores: NonNullable<MatchedGroup['scores']> }) {
  const active = strategies.filter(k => scores[k].paper.trades > 0);
  if (!active.length) return null;
  const days = scores.prior.paper.curve.length;
  const values = active.flatMap(k => scores[k].paper.curve);
  const high = Math.max(0, ...values), low = Math.min(0, ...values);
  const y = (n: number) => high === low ? 50 : 5 + 90 * (high - n) / (high - low);
  return <figure className="rounded-xl bg-zinc-900/70 p-3 text-xs text-zinc-400">
    <figcaption className="flex flex-wrap items-center justify-between gap-2">
      <span className="font-medium text-zinc-200">Cumulative profit</span>
      <span className="flex flex-wrap gap-x-3 gap-y-1">{active.map(k =>
        <span key={k} style={{ color: colors[k] }}>{names[k]}</span>)}</span>
    </figcaption>
    <div className="mt-3 flex gap-3 tabular-nums">
      <div className="flex flex-col justify-between text-right">
        <span>{money.format(high)}</span><span>{money.format(low)}</span>
      </div>
      <svg className="h-28 min-w-0 flex-1" role="img" aria-label="Cumulative paper profit" viewBox="0 0 100 100" preserveAspectRatio="none">
        <desc>{active.map(k => names[k] + ' ' + scores[k].paper.curve.map(v => money.format(v)).join(', ')).join('. ')}</desc>
        {[...new Set([high, 0, low])].map(v => <line key={v} x1="0" x2="100" y1={y(v)} y2={y(v)}
          stroke={v === 0 ? '#71717a' : '#3f3f46'} vectorEffect="non-scaling-stroke"/>)}
        {active.map(k => <polyline key={k} points={[0, ...scores[k].paper.curve].map((n, i) => (100 * i / days) + ',' + y(n)).join(' ')}
          fill="none" stroke={colors[k]} strokeWidth="2" strokeLinejoin="round"
          strokeDasharray={k === 'raw' ? '5 4' : undefined} vectorEffect="non-scaling-stroke"/>)}
      </svg>
    </div>
    <div className="mt-1 flex justify-between gap-2">
      <span>Start</span><span>Day {days} · Latest update</span>
    </div>
  </figure>;
}

export function ProfitComparison({ comparison }: { comparison: Comparison }) {
  const [market, setMarket] = useState<keyof typeof markets>('combined');
  const g = comparison[market];
  const traded = strategies.some(k => g.scores?.[k].paper.trades);
  return <section aria-label="Profit comparison" className="space-y-3 border-t border-zinc-800 pt-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h4 className="text-base font-semibold text-white">Profit comparison</h4>
      <div role="group" aria-label="Profit comparison market" className="flex flex-wrap gap-1 rounded-xl bg-zinc-900 p-1 text-xs sm:text-sm">
        {(Object.keys(markets) as (keyof typeof markets)[]).map(k =>
          <button type="button" key={k} aria-pressed={k === market} onClick={() => setMarket(k)}
            className="min-h-11 rounded-lg px-2 text-zinc-400 hover:text-white aria-pressed:bg-emerald-400/10 aria-pressed:text-emerald-200 sm:px-4">
            {markets[k]}
          </button>)}
      </div>
    </div>
    <p className="text-sm leading-relaxed text-zinc-300">
      <strong className="font-medium text-emerald-200">Winner + value</strong> uses the current Bitcoin forecast and the rolling weather adjustment.
      {' '}It buys YES or NO only when that side is above 50% and the price passes the cost and risk checks.
    </p>
    <div className="space-y-1 text-xs leading-relaxed text-zinc-400">
      <p>All three strategies use the same contracts from {utc(comparison.start)} UTC. Earlier forecasts remain in the full test below.</p>
      <p aria-live="polite" className="font-medium tabular-nums text-zinc-200">
        {g.settled} settled · {g.pending} pending · {g.missed} missed
      </p>
    </div>
    {g.scores && <ProfitChart scores={g.scores}/>}
    <Performance scores={g.scores}/>
    {!traded && <p className="rounded-lg bg-zinc-900/70 p-3 text-xs text-zinc-300">
      {g.settled ? 'No trades qualified on these settled contracts.' : g.pending
        ? 'Forecasts are locked. Profit and accuracy appear after settlement.'
        : 'Waiting for the first matched forecast. Profit and accuracy appear after settlement.'}
    </p>}
    {market === 'weather' && <CityProfit groups={comparison.cities}/>}
    {g.scores && <div className="space-y-1 text-xs leading-relaxed text-zinc-400">
      <p>ROI divides net profit by total outlay, including fees and 0.5¢ slippage per contract. Max drawdown is the largest drop from a running profit peak as results arrive.</p>
      <p>Win rate covers trades. Forecast accuracy covers all settled contracts. A dash means no trades or no observation.</p>
    </div>}
  </section>;
}
