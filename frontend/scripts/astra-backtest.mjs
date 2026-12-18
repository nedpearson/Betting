// Offline by default. --astra uses one bounded, structured review per uncached event.
// Settlement, ticker, source URLs, side, quantity and dates never enter the model input.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { analyze, MODEL, PROMPT_VERSION, researchInput, validResearch } from '../api/_astra.mjs';
import { calculateQuadraticTakerFee } from '../api/_eval.ts';

export function publicSnapshot({domain, evidence, baseline, yesBid, yesAsk}) {
  return {domain, evidence, baseline, yesBid, yesAsk};
}

export function validateRows(rows) {
  if (!Array.isArray(rows) || !rows.length) throw Error('Empty evaluation set');
  const seen = new Set();
  for (const r of rows) {
    const event = r.ticker?.split('-').slice(0,2).join('-');
    if (!event || seen.has(event) || !['btc','weather'].includes(r.domain) ||
        !(Date.parse(r.asOf) < Date.parse(r.close) && Date.parse(r.close) <= Date.parse(r.settledAt) &&
          Date.parse(r.settledAt) <= Date.now()) ||
        !researchInput(publicSnapshot(r)) || ![r.baseline,r.yesBid,r.yesAsk].every(Number.isFinite) ||
        ![0,1].includes(r.outcome) || !['yes','no',null].includes(r.side) ||
        !Number.isSafeInteger(r.quantity) || r.quantity < 0 || (r.side === null) !== (r.quantity === 0) ||
        (r.side === 'no' && r.yesBid <= 0) || (r.side === 'yes' && r.yesAsk <= 0))
      throw Error('Invalid, duplicate or unresolved event at row '+(seen.size+1));
    seen.add(event);
  }
  return [...rows].sort((a,b) => Date.parse(a.asOf)-Date.parse(b.asOf));
}

const midpoint = r => (r.yesBid + r.yesAsk) / 2;
const blend = r => (r.baseline + midpoint(r)) / 2;
const flagged = r => r.review.flag !== 'clear';
const round = n => Number(n.toFixed(6));

export function forecast(rows, probability) {
  let brier = 0, logLoss = 0, correct = 0;
  for (const r of rows) {
    const p = probability(r);
    brier += (p-r.outcome)**2;
    logLoss -= Math.log(Math.max(1e-12, r.outcome ? p : 1-p));
    correct += Number((p >= 0.5) === Boolean(r.outcome));
  }
  return {n:rows.length, brier:round(brier/rows.length), logLoss:round(logLoss/rows.length),
    accuracy:round(correct/rows.length)};
}

// Use integer price ticks for exchange fills. A binary float just above a
// whole cent (e.g. 25 contracts at $0.20) would otherwise add a cent.
function fillFee(quantity, price) {
  const ticks = Math.round(price * 10000);
  const numerator = 7 * quantity * ticks * (10000 - ticks);
  if (price === ticks / 10000 && Number.isSafeInteger(numerator))
    return Math.ceil(numerator / 100000000) / 100;
  return calculateQuadraticTakerFee(quantity, price);
}

export function paper(rows) {
  let trades = 0, wins = 0, contracts = 0, cost = 0, fees = 0, payout = 0;
  for (const r of rows) {
    if (!r.side) continue;
    const price = r.side === 'yes' ? r.yesAsk : round(1-r.yesBid);
    const win = r.side === 'yes' ? r.outcome : 1-r.outcome;
    trades++;
    wins += win;
    contracts += r.quantity;
    payout += win*r.quantity;
    cost += price*r.quantity;
    fees += fillFee(r.quantity,price);
  }
  return {trades,wins,contracts,cost:round(cost),fees:round(fees),net:round(payout-cost-fees),
    netWithHalfCentSlippage:round(payout-cost-fees-0.005*contracts)};
}

// Predefined shadow rule only. Never override production probabilities or submit orders.
// Check against always blending to distinguish model selection from simple shrinkage.
function scores(rows) {
  const paired = rows.filter(r => r.review);
  const controls = sample => ({
    current:forecast(sample,r => r.baseline), marketMid:forecast(sample,midpoint),
    alwaysHalfMarket:forecast(sample,blend), currentPaper:paper(sample),
  });
  return {
    ...controls(rows), reviewed:paired.length,
    comparison:paired.length ? {
      ...controls(paired),
      flags:Object.fromEntries(['clear','gap','conflict','sensitive'].map(f => [f,paired.filter(r => r.review.flag === f).length])),
      astraHalfMarketWhenFlagged:forecast(paired,r => flagged(r) ? blend(r) : r.baseline),
      astraSkipFlaggedPaper:paper(paired.filter(r => !flagged(r))),
    } : null,
  };
}

export async function replay(rows, review) {
  const records = [];
  let error = null;
  for (const row of validateRows(rows)) {
    let result = null;
    if (review && !error) {
      const reply = await review(publicSnapshot(row));
      if (reply?.model === MODEL && reply.prompt === PROMPT_VERSION && reply.probability_weight === 0 && reply.verified === false &&
          validResearch(reply.review,row.evidence.length)) result = reply.review;
      else error = reply?.code ?? 'invalid_output'; // stop spending on provider failures
    }
    records.push({...row,review:result});
  }
  const groups = {all:records};
  for (const domain of new Set(records.map(r => r.domain))) groups[domain] = records.filter(r => r.domain === domain);
  return {
    model:MODEL, prompt:PROMPT_VERSION, error, status:!review ? 'baseline_only' :
      error ? (records.some(r => r.review) ? 'partial' : 'unavailable') : 'complete',
    scores:Object.fromEntries(Object.entries(groups).map(([name,sample]) => [name,scores(sample)])),
    records,
  };
}

async function cachedReview(input) {
  const hash = createHash('sha256').update(JSON.stringify([MODEL,PROMPT_VERSION,input])).digest('hex');
  const path = join('data','reviews',hash+'.json');
  try {
    return JSON.parse(await readFile(path,'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const reply = await analyze(input,process.env.OPENAI_API_KEY);
  if (reply.review) {
    await mkdir('data/reviews',{recursive:true});
    await writeFile(path,JSON.stringify(reply),{flag:'wx'});
  }
  return reply;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const enabled = args[0] === '--astra';
  if (enabled) args.shift();
  if (!args.length) throw Error('Usage: node scripts/astra-backtest.mjs [--astra] rows.json [other-rows.json]');
  const rows = (await Promise.all(args.map(async file => JSON.parse(await readFile(file,'utf8'))))).flat();
  if (enabled && rows.length > 100) throw Error('Limit each paid run to 100 events');
  const {records,...summary} = await replay(rows,enabled ? cachedReview : null);
  await mkdir('data',{recursive:true});
  const sample = createHash('sha256').update(JSON.stringify(rows)).digest('hex').slice(0,12);
  const path = 'data/'+PROMPT_VERSION+'-'+sample+'-'+summary.status+'.json';
  await writeFile(path,JSON.stringify({...summary,records},null,2)+'\n');
  console.log(JSON.stringify(summary,null,2));
  console.error('Audit records:',path);
  if (summary.error) process.exitCode = 1;
}
