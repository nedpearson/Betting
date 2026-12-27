import { useState } from 'react';
import { AstraReview } from './AstraReview';
import audit from '../forwardAudit.json';
import history from '../quarterHistory.json';
import spot from '../quarterSpot.json';

const checked = spot.reduce((n, r) => n + r.eligibleBooks, 0);
const cleared = spot.reduce((n, r) => n + r.trades, 0);
const best = (Math.max(...spot.map(r => r.maxEdge)) * 100).toFixed(3);
const unstable = spot.every(r => r.omitDay[0] < 0 && r.omitDay[1] > 0);

// Dated public aggregates only. Use the same data for the screen and Astra.
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 3 });
const count = (n: number) => n.toLocaleString('en-US');
const rate = (n: number) => (n * 100).toFixed(1) + '%';
const forward = audit.forward.combined;
const paper = forward.models.winner.paper;
const prior = audit.historical.combined.models.winner.paper;
const keys = ['market', 'prior', 'raw', 'winner'] as const;
const samples = [audit.historical.weather, audit.forward.weather, audit.historical.btc, audit.forward.btc]
  .map((group, i) => [['Weather · replay', 'Weather · forward', 'Hourly BTC · replay', 'Hourly BTC · forward'][i],
    group.settled, ...keys.map(k => group.models[k].brier.toFixed(4))]);
const table = ['Sample', 'Settled', 'Midpoint', 'Current', 'Revised', 'Winner + Value'];
const times = [10, 5, 2] as const;
const assets = ['KXBTC15M','KXETH15M','KXSOL15M','KXXRP15M'] as const;
const evidence = [
  'Frozen public model audit. Forward journal through ' + audit.journal.lastRecordedAt + '. Evaluate any demonstrated after-cost advantage. Keep the 15-minute price study separate from hourly BTC and daily weather models.',
  'Matched YES Brier scores, lower is better. ' + table.join(' / ') + '. ' + samples.map(s => s.join(' / ')).join('. '),
  'Retrospective Winner + Value used in model selection. Paper net $' + prior.netUsd + ' on ' + prior.trades + ' trades. Three-day block interval for net per event includes zero. One weather bracket per city-day. BTC Winner uses Current probabilities.',
  'Forward matched since ' + audit.forward.start + '. Winner + Value ' + paper.wins + '/' + paper.trades + ' trades won, net USD ' + paper.netUsd + ' on ' + paper.costUsd + ' outlay, later adequate book on ' + paper.supported + '. Pending ' + forward.pending + ', missed ' + forward.missed + '. Only ' + forward.days + ' decision dates.',
  '15-minute BTC, ETH, SOL, XRP. ' + history.from + ' through ' + history.through + ' UTC. Bid over 50 cents, spread at most 3 cents. Overlapping studies. ' + times.map(t => {
    const s = history.summary[t].all;
    const g = history.gaps[t];
    return t + ' min left, ' + s.wins + '/' + s.trades + ' wins, USD ' + s.net + ' paper net. Separately, after 21 days of calibration, last-week gaps of at least 3 cents after costs returned USD ' + g.point.net + ' on ' + g.point.trades + ' trades. ' + g.buffered.trades + ' gaps survived a two-standard-error buffer';
  }).join('. '),
  'Five minutes left, pooled Coinbase spot proxy plus Kalshi midpoint, two separate 21-day fits and seven-day tests. ' +
    spot.map(r => r.split + ' to ' + r.through + ', matched ' + r.matched + ', midpoint / price calibration / spot Brier ' +
      [r.market,r.calibrated,r.spot].join(' / ') + ', spot minus market dropping one date at a time ' + r.omitDay.join(' to ')).join('. ') +
    '. Across both tests ' + cleared + ' of ' + checked + ' spread-eligible books cleared 3 cents net. Highest modeled margin ' + best + ' cents. ' +
  'One contract at the ask, rounded quadratic fee and 0.5 cent slippage. Fills unverified, historic depth unknown, outcomes correlated. No independent 15-minute model or live profitability established. Research only.',
];

function QuarterResults() {
  const [minutes, setMinutes] = useState<typeof times[number]>(5);
  const slice = history.summary[minutes], result = slice.all, test = history.gaps[minutes];
  return <section aria-label="15-minute replay" className="mb-4 rounded-lg bg-zinc-950/50 p-3 text-xs leading-relaxed">
    <h3 className="text-base font-semibold text-white">15-minute favorites</h3>
    <p>{history.from} to {history.through} UTC · {count(history.coverage.finalized)} settled · {count(history.coverage.expected - history.coverage.finalized)} missing windows</p>
    <div className="my-2 flex gap-1">{times.map(t => <button type="button" key={t} aria-pressed={minutes === t}
      onClick={() => setMinutes(t)} className="min-h-11 flex-1 rounded-lg border border-zinc-700 px-1 aria-pressed:border-cyan-300 aria-pressed:bg-cyan-950 aria-pressed:text-cyan-100">{t} min left</button>)}</div>
    <p className="text-sm font-semibold tabular-nums text-white">{count(result.wins)} of {count(result.trades)} won ({rate(result.wins / result.trades)})</p>
    <p className="text-sm font-semibold tabular-nums text-amber-200">{money.format(result.net)} paper net · {rate(result.net / result.cost)} on cost</p>
    <div className="my-2 grid grid-cols-2 gap-1 sm:grid-cols-4">{assets.map(id =>
      <div key={id} className="rounded bg-zinc-900 p-2 tabular-nums">{id.slice(2,-3)} <strong>{money.format(slice[id].net)}</strong></div>)}</div>
    <p>One contract at the ask when the favorite bid exceeded 50¢ and the spread was at most 3¢. Includes estimated fees and 0.5¢ slippage. No historical depth or confirmed fills. The three time windows overlap.</p>
    <div className="mt-3 border-t border-zinc-700 pt-3">
      <h4 className="font-semibold text-white">Did 3¢ gaps hold up?</h4>
      <p>Using the first 21 days to estimate probabilities, we tested both sides in the final 7 days. {test.point.trades} apparent gaps cleared 3¢ after costs. Paper net was {money.format(test.point.net)}.</p>
      <p className="mt-1 font-medium text-amber-200">{test.buffered.trades} gaps survived a two-standard-error buffer for uncertainty.</p>
    </div>
  </section>;
}

export function ModelAudit({owner}: {owner: boolean}) {
  return <details className="min-w-0 rounded-xl border border-zinc-800 px-4 pb-1 text-sm text-zinc-300">
    <summary className="cursor-pointer py-3">See model results · Dec 20 audit</summary>
    <h3 className="font-semibold text-white">Hourly Bitcoin and daily weather</h3>
    <p className="mt-1">Winner + Value earned {money.format(prior.netUsd)} in replay. In the forward test it won {paper.wins} of {paper.trades} paper trades for {money.format(paper.netUsd)} on {money.format(paper.costUsd)}. Only {paper.supported} had a later book supporting the price.</p>
    <p className="mt-2 text-xs">Lower Brier scores mean better probability estimates. The midpoint beat all three models on these samples.</p>
    <div className="my-3 overflow-x-auto">
      <table aria-label="Brier scores" className="w-full whitespace-nowrap text-right text-xs tabular-nums">
        <thead><tr>{table.map(h => <th scope="col" className="p-2 first:text-left" key={h}>{h}</th>)}</tr></thead>
        <tbody>{samples.map(([name, ...values]) => <tr key={name} className="border-t border-zinc-800">
          <th scope="row" className="p-2 text-left font-normal">{name}</th>
          {values.map((v, i) => <td key={i} className="p-2">{v}</td>)}
        </tr>)}</tbody>
      </table>
    </div>
    <p className="mb-2 text-xs">Matched through <time dateTime={audit.journal.lastRecordedAt}>{audit.journal.lastRecordedAt.slice(0,16).replace('T',' ')} UTC</time> · {forward.settled} settled · {forward.pending} pending · {forward.missed} missed. Three decision dates are too few to establish a reliable advantage.</p>
    <details className="my-3 rounded-lg border border-zinc-800 px-3">
      <summary className="min-h-11 cursor-pointer py-3 text-slate-300">Archived 15-minute studies</summary>
      <QuarterResults/>
      <section aria-label="Coinbase price study" className="mb-4 space-y-2 rounded-lg border border-zinc-800 p-3 text-xs leading-relaxed">
        <h3 className="text-base font-semibold text-white">Did Coinbase prices help?</h3>
        <p className="font-semibold text-amber-200">{cleared} of {count(checked)} eligible 15-minute contracts cleared 3¢ after estimated costs. Best modeled margin was {best}¢.</p>
        <p>With five minutes left, we compared the market with two forecasts trained on the prior 21 days. One adjusts market prices alone. The other also uses Coinbase price changes and volatility through the previous minute.</p>
        <details>
          <summary className="min-h-11 cursor-pointer py-3 text-cyan-200">Compare both test weeks</summary>
          <p>Lower Brier scores are better. Each week includes all matched quotes, before the 3¢ spread limit.</p>
          {spot.map(r=><div key={r.split} className="mt-2 border-t border-zinc-800 pt-2">
            <p>{r.split} to {r.through} UTC · {count(r.matched)} matched</p>
            <dl className="mt-1 grid grid-cols-3 gap-1 tabular-nums">
              {([['Market',r.market],['Adjusted',r.calibrated],['With spot',r.spot]] as const).map(([name,value])=>
                <div key={name}><dt className="text-zinc-400">{name}</dt><dd>{value.toFixed(6)}</dd></div>)}
            </dl>
          </div>)}
          {unstable&&<p className="mt-2">Dropping one date could reverse the advantage over the market in both weeks. Coinbase is only a proxy for the settlement index.</p>}
        </details>
      </section>
    </details>
    {owner && <AstraReview title="Model audit" input={{domain: 'calibration', evidence}} />}
  </details>;
}
