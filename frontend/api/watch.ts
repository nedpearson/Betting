import { reviewExits, reviewPlan } from './_exit_review.mjs';
import { recordPaper } from './_paper_watch.js';
import { liveSignals } from './_watch_feed.js';
import { changes, reviewRows, reviewBody } from './_watch_rules.js';
import { storeWatch } from './_watch_store.js';
import { createKeys, notify } from './_watch_push.js';
import { minuteWorker } from './_minute_paper.js';
import { feedAlertWorker } from './_minute_alert.js';

export const config = { maxDuration: 60 };

// No user credentials or inputs are accepted here. The scheduler issues and
// consumes a single-use nonce before any portfolio lookup or billable work.
export default async function watch(req:any, res:any) {
  res.setHeader('Cache-Control','private, no-store');
  if (req.method !== 'POST') return res.status(405).json({ok:false});
  if (req.body && Object.hasOwn(req.body,'feedToken')) return feedAlertWorker(req,res);
  // Independent scheduler and nonce. This path never enters the account watcher.
  if (req.body && Object.hasOwn(req.body,'minuteToken')) return minuteWorker(req,res);
  const token = req.body?.token;
  if (process.env.VERCEL_ENV !== 'production' || req.headers?.host !== 'betting.bridgebox.ai' ||
      typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) return res.status(403).json({ok:false});
  let run;
  try { run = await storeWatch('begin',{token}); }
  catch { return res.status(403).json({ok:false}); }

  try {
    const source = await liveSignals(req);
    const observed = Date.now();
    const update = changes(run.previous,source,observed);
    const key = process.env.BOI_AI_REVIEW_ENABLED === 'true' && process.env.OPENAI_API_KEY?.trim();
    const saved = await storeWatch('save', {
      runId:run.runId, ...update, canReview:!!key && reviewRows(update.notices).length > 0,
      ...(run.needKeys ? {keys:createKeys()} : {}),
    });
    // Failure or slow settlement in the simulator must never suppress alerts.
    const paper = source.paper && recordPaper(source.paper, observed).catch(() => {
      console.warn('Paper exit check unavailable');
    });
    // Publish rule alerts before spending any time on a confirmation.
    await Promise.allSettled(saved.events.filter((e:any) => e.kind !== 'REVIEW').map((event:any) => notify(event, saved.devices, saved.keys,
      endpoint => storeWatch('unsubscribe',{endpoint}))));
    const rows = reviewRows(saved.events) as (typeof update.notices[number] & {id:number})[];
    if (saved.charge && key && rows.length) {
      // Use the already-reserved request for both tasks, never a second call.
      const checkPlan = rows.some(row => row.plan);
      const reviewBatch = checkPlan ? reviewPlan : reviewExits;
      const result = await reviewBatch(reviewBody(rows),key).catch(() => null);
      await Promise.allSettled(rows.map(({id}, i) => {
        const review = result?.reviews?.[i];
        const rule = review?.rule && rows[i].plan ? ' · ' + review.rule : '';
        const confirmation = review ? review.action + ' · ' + review.why + rule : 'Confirmation unavailable.';
        return storeWatch('confirm',{id,confirmation});
      }));
    }
    await paper;
    return res.status(200).json({ok:true});
  } catch {
    return res.status(503).json({ok:false});
  }
}
