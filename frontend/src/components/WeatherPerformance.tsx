import { useEffect, useState } from 'react';
import { fetchForwardSummary, money, weatherEvidence, type Summary } from './forwardScores';
import { MinutePaperStatus } from './MinutePaperStatus';

export function WeatherPerformance() {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<Summary | 'loading' | null>(null);
  useEffect(()=>{
    if (!revision) return;
    const controller = new AbortController();
    const timer = setTimeout(()=>controller.abort(), 8000);
    let active = true;
    setResult('loading');
    fetchForwardSummary(controller.signal)
      .then(data=>{ if (active) setResult(data); })
      .catch(()=>{ if (active) setResult(null); })
      .finally(()=>clearTimeout(timer));
    return ()=>{active=false; clearTimeout(timer); controller.abort();};
  },[revision]);
  const data = result && result!=='loading' ? result : null;
  const scores = data && weatherEvidence(data), winner = scores?.winner;
  return <div className="space-y-1 text-sm text-slate-300">
    <MinutePaperStatus/>
    <button type="button" className="min-h-11 text-sky-200 underline" disabled={result==='loading'}
      onClick={()=>setRevision(n=>n+1)}>{result==='loading' ? 'Checking paper results…' : 'Check paper results'}</button>
    {revision>0 && result!=='loading' && <div role="status">
      {data && scores ? <>
        <p>Public day-ahead test · {scores.settled} settled forecasts · {new Date(data.updated).toLocaleString('en-US',
          {timeZone:'America/Chicago',dateStyle:'medium',timeStyle:'short'})} CT</p>
        <p>{scores.better} of {scores.tested} models beat the market midpoint on probability accuracy (Brier score).
          {' '}{scores.traded ? scores.losses+' of '+scores.traded+' strategies with trades lost money after costs.' : 'No paper trades yet.'}</p>
        {!!winner?.trades && <p>Winner + value · {winner.wins} wins in {winner.trades} simulated trades · {money.format(winner.netWithHalfCentSlippage)} net on {money.format(winner.outlay)}.</p>}
        <p className="text-xs text-slate-400">One contract per trade with estimated fees and 0.5¢ slippage. This test excludes personal trades and intraday MinuteTemp forecasts.</p>
      </> : 'Verified paper results unavailable. Weather remains research only.'}
    </div>}
  </div>;
}
