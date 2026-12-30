import { provider } from './_access.js';
import { sendMinuteAlert } from './_minute_push.js';

async function notice(op:'begin'|'complete',args:Record<string,unknown>) {
  const result=await provider('/rest/v1/rpc/boi_minute_feed_notice',{
    p_gate:process.env.BOI_MEMBER_GATE,op,args,
  });
  if (!result.ok || !result.data || result.data.error) throw Error('Feed notification unavailable');
  return result.data;
}

// Never trust a caller-supplied destination or message. Only a one-use,
// scheduler-issued challenge can claim an outstanding notification.
export async function feedAlertWorker(req:any,res:any) {
  const token=req.body?.feedToken;
  if (process.env.VERCEL_ENV!=='production' || req.method!=='POST' ||
      req.headers?.host!=='betting.bridgebox.ai' || typeof token!=='string' ||
      !/^[0-9a-f]{64}$/.test(token) || Object.keys(req.body).length!==1)
    return res.status(403).json({ok:false});
  let run;
  try { run=await notice('begin',{token}); }
  catch { return res.status(403).json({ok:false}); }
  try {
    if (!run.claim || !run.event) throw Error();
    const counts=await sendMinuteAlert(run.event,run.devices,run.keys);
    const result=await notice('complete',{claim:run.claim,...counts});
    if (!result.ok || !counts.delivered) throw Error();
    return res.status(200).json({ok:true});
  } catch { return res.status(503).json({ok:false}); }
}
