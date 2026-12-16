import { requireAuth } from './_auth.js';
import { researchTelemetry } from './_research.js';
import { tryProxyToBackend } from './_backend.js';
export default async function handler(req:any,res:any){
  const user = await requireAuth(req, res);
  if (!user) return;
  res.setHeader('Cache-Control','private, no-store');
  if(req.method!=='GET')return res.status(405).json({error:'Method not allowed'});
  const worker = await researchTelemetry(); if(worker) return res.status(200).json(worker.calibration);
  const backend=await tryProxyToBackend('/api/calibration');
  if(backend.proxied&&backend.data&&typeof backend.data.resolved_count==='number'){
    return res.status(200).json({...backend.data,status:'RETROSPECTIVE_NOT_CERTIFIED'});
  }
  return res.status(200).json({status:'EVIDENCE_UNAVAILABLE',resolved_count:null,brier_score:null,log_loss:null,expected_calibration_error:null,
    note:'No independently verified calibration dataset available from the persistent backend.'});
}
