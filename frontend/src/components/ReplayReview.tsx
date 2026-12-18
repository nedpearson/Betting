import { useState } from 'react';
import { AstraReview } from './AstraReview';

type Forecast = { n: number; brier: number; logLoss: number; accuracy?: number };
type Paper = { trades: number; wins: number; net: number };
type Scores = {
  current: Forecast; marketMid: Forecast; currentPaper: Paper;
  reviewed: number;
  comparison: null | {
    flags?: Record<string, number>;
    current: Forecast; currentPaper: Paper; marketMid: Forecast; alwaysHalfMarket: Forecast;
    astraHalfMarketWhenFlagged: Forecast; astraSkipFlaggedPaper: Paper;
  };
};
type Report = Record<'all' | 'weather' | 'btc', Scores>;
function validForecast(x: Forecast, n: number) {
  return x?.n === n && Number.isSafeInteger(n) && n > 0 && Number.isFinite(x.brier)
    && x.brier >= 0 && x.brier <= 1 && Number.isFinite(x.logLoss) && x.logLoss >= 0;
}
function validPaper(p: Paper, n: number) {
  return Number.isSafeInteger(p?.trades) && p.trades >= 0 && p.trades <= n && Number.isSafeInteger(p.wins)
    && p.wins >= 0 && p.wins <= p.trades && Number.isFinite(p.net);
}
function validGroup(s: Scores) {
  const n = s?.current?.n, k = s?.reviewed, c = s?.comparison;
  if (c?.flags != null) {
    const counts = [c.flags.clear, c.flags.gap, c.flags.conflict, c.flags.sensitive ?? 0];
    if (!counts.every(x => Number.isSafeInteger(x) && x >= 0) || counts.reduce((a,b) => a+b,0) !== k) return false;
  }
  return validForecast(s?.current,n) && validForecast(s.marketMid,n) && validPaper(s.currentPaper,n)
    && (c === null ? k === 0 : k <= n && validForecast(c?.current,k) && validForecast(c?.marketMid,k) && validForecast(c?.alwaysHalfMarket,k)
      && validForecast(c?.astraHalfMarketWhenFlagged,k) && validPaper(c.currentPaper,k) && validPaper(c.astraSkipFlaggedPaper,k));
}

function describe(name: string, f: Forecast, p?: Paper) {
  const forecast = name + ' · ' + f.n + ' forecasts · Brier ' + f.brier.toFixed(4) + ' · Log loss ' + f.logLoss.toFixed(4)
    + (typeof f.accuracy === 'number' && f.accuracy >= 0 && f.accuracy <= 1 ? ' · Accuracy ' + (100*f.accuracy).toFixed(1) + '%' : '');
  return p ? forecast + ' · ' + p.wins + ' wins in ' + p.trades + ' simulated trades · ' +
    p.net.toLocaleString('en-US',{style:'currency',currency:'USD'}) + ' after fees' : forecast;
}

// Imported reports stay local. Only the selected group's numeric summary may be reviewed.
export function ReplayReview() {
  const [scores,setScores] = useState<Report | null>(null);
  const [group,setGroup] = useState<keyof Report>('all');
  const [error,setError] = useState(false);
  const [loading,setLoading] = useState(false);
  async function load(file: File) {
    setScores(null); setError(false); setLoading(true);
    try {
      if (file.size > 5000000) throw Error();
      const report = JSON.parse(await file.text());
      if (report.model !== 'gpt-6.3-astra' || !['research-v1','research-v2'].includes(report.prompt) || !validGroup(report.scores.all)
        || ['weather','btc'].some(k => report.scores[k] != null && !validGroup(report.scores[k]))) throw Error();
      setScores(report.scores); setGroup('all');
    } catch { setError(true); } finally { setLoading(false); }
  }
  const s = scores?.[group], c = s?.comparison;
  const evidence = s ? [
    describe('Current model',s.current,s.currentPaper),describe('Market midpoint',s.marketMid),
    ...(c ? [describe('Current model on reviewed events',c.current,c.currentPaper),
      describe('Market midpoint on reviewed events',c.marketMid),
      describe('Always blend halfway toward midpoint',c.alwaysHalfMarket),
      describe('Blend halfway on Astra flags and skip flagged trades',c.astraHalfMarketWhenFlagged,c.astraSkipFlaggedPaper)] : []),
  ] : [];
  return <section className="rounded-2xl border border-zinc-800 bg-[#0c1114] p-5 space-y-3 text-sm">
    <h3 className="font-semibold text-white">Historical replay</h3>
    <p className="text-zinc-400">Open a JSON report from the backtest command. The file stays on this device. Lower Brier scores and log loss mean better forecasts.</p>
    <label className="block">Backtest report
      <input className="block mt-2 w-full text-zinc-400 file:mr-3 file:rounded-xl file:bg-zinc-800 file:px-3 file:py-3 file:text-white" type="file" accept=".json" disabled={loading}
        onChange={e => {const file=e.target.files?.[0]; if(file) void load(file); e.target.value='';}}/>
    </label>
    {error && <p role="alert" className="text-amber-200">Choose a valid research-v1 or research-v2 report up to 5 MB.</p>}
    {scores && s && <>
      <select aria-label="Replay group" className="rounded-xl bg-zinc-800 p-3" value={group} onChange={e=>setGroup(e.target.value as keyof Report)}>
        <option value="all">All events</option>{scores.weather && <option value="weather">Weather</option>}{scores.btc && <option value="btc">Bitcoin</option>}
      </select>
      <p className="text-amber-200">Local report · {s.reviewed} of {s.current.n} events reviewed by Astra. {c ? 'Compare only the matched events.' : 'No Astra comparison available.'}</p>
      {c?.flags && <p className="text-zinc-300">Usable {c.flags.clear} · Missing inputs {c.flags.gap} · Conflicts {c.flags.conflict}{c.flags.sensitive != null && ' · Sensitive ' + c.flags.sensitive}</p>}
      {c?.astraSkipFlaggedPaper.trades === 0 && <p className="text-xs text-amber-200">No trades taken. This run cannot show profitability on executed trades.</p>}
      {evidence.map(line => <p className="tabular-nums text-zinc-300" key={line}>{line}</p>)}
      <AstraReview key={group} title="Review historical errors" input={{domain:'calibration',evidence}}/>
    </>}
  </section>;
}
