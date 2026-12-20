import { AstraReview } from './AstraReview';

// Frozen, public aggregate evidence only. Regenerate via quant-validation.mjs.
// Feed exactly these rows to both the display and the reviewer. Never interpolate
// a live market, account record or private observation in this prompt.
const samples = [
  ['Weather · Nov', 112, '0.2408', '0.3259', '0.3183', '0.2943'],
  ['Weather · Dec', 44, '0.2380', '0.4104', '0.3863', '0.3292'],
  ['Weather · forward', 4, '0.1945', '0.2968', '0.3095', '0.1782'],
  ['Bitcoin · earlier', 163, '0.2139', '0.2333', '0.2243', '0.2333'],
  ['Bitcoin · extension', 92, '0.1449', '0.1495', '0.1508', '0.1495'],
  ['Bitcoin · original', 50, '0.1932', '0.2142', '0.2073', '0.2142'],
  ['Bitcoin · forward', 43, '0.1415', '0.1649', '0.1565', '0.1649'],
] as const;
const table = ['Sample', 'Settled', 'Midpoint', 'Current', 'Revised', 'Winner + Value'];
const evidence = [
  'Betting December 20, 2026 audit. Frozen public replay of be4b340 inputs and forward journal 8255744 through 2026-12-20 05:55 UTC. Evaluate whether these comparisons support improving on the Kalshi midpoint.',
  'Matched YES Brier scores, lower is better. ' + table.join(' / ') + '. ' + samples.map(s => s.join(' / ')).join('. '),
  'Historical windows are retrospective. One selected bracket per city-day, four weather cities. Current uses 12 UTC, Revised uses 18 UTC. Winner changes weather bias corrections and entry selection. Bitcoin Winner uses Current probabilities.',
  'Weather forward results span one decision date, with seven unresolved forecasts. Bitcoin comparison has one unresolved and eight missed windows. Consecutive events and cities can be correlated.',
  'Winner weather paper net 0.02 USD on 12 December trades and 2.075 USD on 51 November trades. Both exploratory paired block intervals include zero. Assumed one contract, rounded quadratic fee and half-cent slippage. Historical fills and depth unverified.',
  'Live multi-source weather differs from this study. Forecast vintage, full settlement provenance and out-of-sample calibration across regimes remain unverified. Midpoints are not execution prices. Research only.',
];
export function ModelAudit() {
  return <details className="min-w-0 rounded-xl border border-zinc-800 px-4 text-sm text-zinc-300">
    <summary className="cursor-pointer py-3">See model results · Dec 20 audit</summary>
    <p>Lower Brier scores mean better probability estimates. Kalshi’s midpoint beat all three models in both historical weather samples.</p>
    <div className="my-3 overflow-x-auto">
      <table aria-label="Brier scores" className="w-full whitespace-nowrap text-right text-xs tabular-nums">
        <thead><tr>{table.map(h => <th scope="col" className="p-2 first:text-left" key={h}>{h}</th>)}</tr></thead>
        <tbody>{samples.map(([name, ...values]) => <tr key={name} className="border-t border-zinc-800">
          <th scope="row" className="p-2 text-left font-normal">{name}</th>
          {values.map((v, i) => <td key={i} className="p-2">{v}</td>)}
        </tr>)}</tbody>
      </table>
    </div>
    <p>Forward results through Dec 19, 11:55 p.m. Central. Four settled weather forecasts cover one day. Seven were still open at cutoff. These studies cannot validate today’s live forecast.</p>
    <AstraReview title="Model audit" input={{domain: 'calibration', evidence}} />
  </details>;
}
