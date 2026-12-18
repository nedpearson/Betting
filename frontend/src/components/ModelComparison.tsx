import { useState } from 'react';
import report from '../modelComparison.json';

type Domain = 'all' | 'btc' | 'weather';
type Variant = 'prior' | 'raw' | 'blend' | 'priorBlend' | 'market';
type Paper = { trades: number; wins: number; net: number; netWithHalfCentSlippage: number };
type Score = { accuracy: number; brier: number; logLoss: number; paper: Paper | null; oneContract: Paper | null };
type Group = { n: number; start: string; end: string } & Record<Variant, Score>;
type Cohort = Record<Domain, Group>;
const cohorts: Record<'prior' | 'fresh', Cohort> = report.cohorts;
const variants: [Variant, string][] = [
  ['prior', 'Previous model'],
  ['raw', 'New model'],
  ['blend', 'New + market'],
  ['priorBlend', 'Previous + market'],
  ['market', 'Market midpoint'],
];

const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const columns = 'grid grid-cols-2 gap-2 min-[460px]:grid-cols-4 md:grid-cols-[1.7fr_repeat(4,minmax(0,1fr))] md:items-center';
const metrics = ['Accuracy', 'Brier score ↓', 'Wins / trades', 'Net after fees'];

function ScoreRow({ name, score, slippage, oneContract }: {
  name: string; score: Score; slippage: boolean; oneContract: boolean;
}) {
  const paper = oneContract ? score.oneContract : score.paper;
  const net = paper && (slippage ? paper.netWithHalfCentSlippage : paper.net);
  const color = net == null || net === 0 ? '' : net > 0 ? 'text-emerald-300' : 'text-rose-300';
  const values = [
    (score.accuracy * 100).toFixed(1) + '%',
    score.brier.toFixed(4),
    paper ? paper.wins + ' / ' + paper.trades : '—',
    net == null ? '—' : dollars.format(net),
  ];
  return <div role="row" className={columns + ' border-t border-zinc-800 py-3 text-zinc-200 md:text-right'}>
    <div role="rowheader" className="col-span-full text-left font-medium text-white md:col-span-1">{name}</div>
    {values.map((value, i) => <div role="cell" key={metrics[i]} className={i === 3 ? color : ''}>
      <span aria-hidden="true" className="block text-xs text-zinc-400 md:hidden">{metrics[i]}</span>
      {value}
    </div>)}
  </div>;
}

// This versioned aggregate is bundled at build time and independent of live calibration.
export function ModelComparison() {
  const [sample, setSample] = useState<keyof typeof cohorts | 'week'>('fresh');
  const [selectedDomain, setDomain] = useState<Domain>('all');
  const [slippage, setSlippage] = useState(false);
  const [oneContract, setOneContract] = useState(false);
  const domain = sample === 'week' ? 'btc' : selectedDomain;
  const group = sample === 'week' ? report.week : cohorts[sample][domain];
  const weather = sample !== 'week' && domain === 'weather' ? report.cohorts[sample].weather : null;
  return <section aria-label="Historical model comparison" className="space-y-4 rounded-2xl border border-zinc-800 bg-[#0c1114] p-4 text-sm sm:p-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-lg font-semibold text-white">Historical model comparison</h3>
      <span className="text-xs font-medium text-amber-200">Simulated trades</span>
    </div>
    <div className="flex flex-wrap items-center gap-3">
      <div role="group" aria-label="Backtest sample" className="flex flex-wrap gap-1 rounded-xl bg-zinc-900 p-1">
        {(['fresh', 'prior', 'week'] as const).map(key => <button key={key} type="button" aria-pressed={sample === key}
          onClick={() => setSample(key)}
          className="min-h-11 rounded-lg px-3 text-zinc-400 hover:text-white aria-pressed:bg-emerald-400/10 aria-pressed:text-emerald-200">
          {key === 'week' ? 'Bitcoin week' : key === 'fresh' ? 'Additional' : 'Original'} · {key === 'week' ? report.week.n : cohorts[key].all.n}
        </button>)}
      </div>
      <select aria-label="Backtest market" disabled={sample === 'week'} value={domain} onChange={e => setDomain(e.target.value as Domain)}
        className="min-h-11 rounded-xl border border-zinc-700 bg-zinc-900 px-3 text-zinc-200">
        <option value="all">All markets</option><option value="btc">Bitcoin</option><option value="weather">Weather</option>
      </select>
      <div className="flex flex-wrap items-center gap-x-4 text-zinc-300 lg:ml-auto">
        <label className="flex min-h-11 cursor-pointer items-center gap-2">
          <input type="checkbox" checked={oneContract} onChange={e => setOneContract(e.target.checked)} className="size-4 accent-emerald-400"/>
          One contract per trade
        </label>
        <label className="flex min-h-11 cursor-pointer items-center gap-2">
          <input type="checkbox" checked={slippage} onChange={e => setSlippage(e.target.checked)} className="size-4 accent-emerald-400"/>
          Add 0.5¢ slippage per contract
        </label>
      </div>
    </div>
    <p aria-live="polite" className="text-sm text-zinc-300">
      <strong className="text-white">{group.n} matched contracts</strong> · Sample period {group.start} to {group.end} UTC
      <span className="mt-1 block text-xs text-zinc-400">Higher accuracy and lower Brier scores are better. Each model can select different trades.</span>
    </p>
    <div role="table" aria-label="Forecast scores and simulated profits" className="tabular-nums">
      <div role="row" className={columns + ' sr-only text-right text-xs text-zinc-400 md:not-sr-only md:pb-2'}>
        <span role="columnheader" className="text-left">Forecast</span>
        {metrics.map(label => <span role="columnheader" key={label}>{label}</span>)}
      </div>
      {variants.map(([key, name]) => <ScoreRow key={key} name={name} score={group[key]} slippage={slippage} oneContract={oneContract}/>)}
      {weather && <ScoreRow name="Previous with later run" score={weather.sameRunPrior} slippage={slippage} oneContract={oneContract}/>}
      {weather && <ScoreRow name="Rolling adjustment" score={weather.rolling} slippage={slippage} oneContract={oneContract}/>}
    </div>
    <div className="space-y-1 text-xs leading-relaxed text-zinc-400">
      {weather && <p className="mb-3 text-sm text-amber-200">The rolling adjustment is exploratory. After reviewing the first results, we tested a correction based on up to 21 earlier settled days per city. It needs a new test period.</p>}
      {sample === 'week' && <p className="mb-3 text-sm text-amber-200">We checked a separate earlier week after seeing how much two Bitcoin trades affected the additional sample. The formulas stayed fixed.</p>}
      {sample === 'fresh' && domain !== 'weather' && <p className="mb-3 rounded-xl bg-amber-400/5 p-3 text-sm text-amber-200">
        The previous model’s two largest Bitcoin wins in the additional sample each assumed a fill of 250 contracts at 2¢ apiece.
        {' '}{oneContract ? 'This view limits each trade to one contract.' : 'Select “One contract per trade” to see how position size affects profit.'}
      </p>}
      <p className="text-zinc-300">Zero trades give no evidence of profitability.</p>
      <p>{domain !== 'weather' && 'Bitcoin uses the last hour of price changes and accounts for the final minute of averaging. '}{domain !== 'btc' && 'Weather uses a later forecast and city corrections learned from September and October settlements. '}</p>
      <p>Both blends use one-third model and two-thirds market midpoint. Comparing the two blends isolates the model change at the same market weight. The midpoint benchmark makes no trades.</p>
      <p>The additional sample covers earlier dates. Each model uses the same entry rules on matched contracts. Simulated fills assume the quoted prices were available for the full trade. Live picks are unchanged.</p>
    </div>
  </section>;
}
