import { ForwardTest } from './ForwardTest';
import { ModelComparison } from './ModelComparison';
import { ReplayReview } from './ReplayReview';
import { AstraReview } from './AstraReview';
import React from 'react';
import type { CalibrationReport } from '../types';
import { ShieldCheck } from 'lucide-react';
interface Props { report: CalibrationReport | null }
const metric=(v:unknown,digits=4)=>typeof v==='number'&&Number.isFinite(v)?v.toFixed(digits):'Unavailable';
export const CalibrationView:React.FC<Props>=({report})=>(
  <section className="space-y-4" aria-label="Model calibration">
    <div className="bg-[#0c1114] border border-zinc-800 rounded-2xl p-5">
      <h2 className="text-xl font-bold text-white flex gap-2 items-center"><ShieldCheck className="w-5 h-5"/> Model Calibration &amp; Verification</h2>
      <p className="mt-3 text-amber-300" role="status">Independent model certification not established.</p>
      <p className="text-sm text-zinc-400 mt-2">{report?.note || 'Historical metrics require a recorded forecast, verified settlement, and time-aligned holdout evaluation.'}</p>
      <p className="text-xs text-zinc-400 mt-2">Report: {report?.status || 'UNAVAILABLE'}. Descriptive scores do not establish forecasting skill or profitability.</p>
    </div>
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
      {([['Resolved records',metric(report?.resolved_count,0)],['Brier score',metric(report?.brier_score)],['Log loss',metric(report?.log_loss)],['Expected calibration error',metric(report?.expected_calibration_error)]]).map(([label,value])=>(
        <div key={label} className="bg-[#0c1114] border border-zinc-800 rounded-xl p-5"><p className="text-sm text-zinc-400">{label}</p><strong className="text-xl text-white">{value}</strong></div>
      ))}
    </div>
    {report && Number(report.resolved_count) > 0 && <AstraReview title="Forecast accuracy" input={{
      domain: 'calibration',
      evidence: [
        'Resolved records · ' + metric(report.resolved_count, 0),
        'Brier score · ' + metric(report.brier_score),
        'Log loss · ' + metric(report.log_loss),
        'Expected calibration error · ' + metric(report.expected_calibration_error),
      ],
    }}/>}
    <ForwardTest />
    <ModelComparison />
    <ReplayReview />
    <div className="bg-[#0c1114] border border-zinc-800 rounded-xl p-5 text-sm text-zinc-300">Live domain scorecards and reliability bins are withheld until supported by reproducible, independently validated evidence. No synthetic benchmarks are shown.</div>
  </section>
);
