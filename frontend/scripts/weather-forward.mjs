// Read-only. Capture can run before settlement or replay an earlier cutoff.
// It returns no outcomes, final prices, settlement times or trading decisions.
import { CITIES } from '../src/weatherOdds.ts';
import { schedule, retrieve, contractAtCutoff, forecastAtCutoff } from './weather-history.mjs';

const HOUR = 3600000;
const iso = t => new Date(t).toISOString();
function requireValid(ok, message) {
  if (!ok) throw Error(message);
}

function planFor(day, cityKey) {
  const key = typeof cityKey === 'string' && cityKey.toLowerCase();
  requireValid(['nyc','chi','mia','lax'].includes(key), 'Unsupported weather city');
  requireValid(typeof day === 'string' && /^20\d\d-\d\d-\d\d$/.test(day) &&
    Number.isFinite(Date.parse(day)) && iso(Date.parse(day)).startsWith(day), 'Invalid weather date');
  return schedule(day, CITIES[key]);
}

// Require the complete bracket ladder, a single station and the same published
// settlement terms as training. Lower and upper tails are exclusive.
function verifiedListing(plan, listing) {
  const markets = listing?.markets;
  requireValid(Array.isArray(markets) && markets.length >= 3 && !listing.cursor, 'Incomplete weather listing');
  const tickers = new Set();
  const ranges = [];
  const station = '(CLI' + plan.city.station.slice(1) + ')';
  for (const m of markets) {
    requireValid(m.event_ticker === plan.event && m.ticker?.startsWith(plan.event+'-') &&
      !tickers.has(m.ticker) && m.market_type === 'binary', 'Unexpected weather contract');
    requireValid(m.rules_primary?.includes(station) &&
      m.rules_primary.includes('according to The Weather Company,'), 'Unsupported weather settlement source');
    tickers.add(m.ticker);
    const {strike_type:type, floor_strike:lo, cap_strike:hi} = m;
    if (type==='less' && Number.isInteger(hi)) ranges.push([-Infinity,hi-1]);
    else if (type==='greater' && Number.isInteger(lo)) ranges.push([lo+1,Infinity]);
    else if (type==='between' && Number.isInteger(lo) && Number.isInteger(hi) && hi>=lo) ranges.push([lo,hi]);
    else throw Error('Invalid weather strike');
  }
  ranges.sort((a,b)=>a[0]-b[0]);
  requireValid(ranges[0][0]===-Infinity && ranges.at(-1)[1]===Infinity &&
    ranges.every(([lo],i)=>!i || lo===ranges[i-1][1]+1), 'Incomplete or overlapping weather strikes');
  return markets;
}

const newerRun = plan => iso(Date.parse(plan.run+'Z')+6*HOUR).slice(0,16);
export function weatherSnapshot(plan, listing, candles, prior, newer) {
  const markets = verifiedListing(plan,listing);
  requireValid(Array.isArray(candles?.market_tickers) && candles.market_tickers.length===markets.length &&
    markets.every(m=>candles.market_tickers.includes(m.ticker)) &&
    candles.adjusted_end_ts === plan.now/1000, 'Incomplete or mistimed weather candles');
  const {contract,close} = contractAtCutoff(plan,listing,candles);
  const {ticker,strike_type,floor_strike,cap_strike} = contract;
  const priorModels = forecastAtCutoff(plan,prior).models;
  const models = forecastAtCutoff(plan,newer,true).models;
  return {
    ticker, asOf:iso(plan.now), close, yesBid:Number(contract.yes_bid), yesAsk:Number(contract.yes_ask),
    features:{
      strike:{strike_type,floor_strike,cap_strike}, models, priorModels,
      run:newerRun(plan)+'Z', priorRun:plan.run+'Z', city:plan.city.key,
    },
  };
}

export async function captureWeather(day, cityKey) {
  const plan=planFor(day,cityKey);
  requireValid(plan.now <= Date.now(), 'Weather cutoff has not passed');
  const [listing,candles,prior] = plan.sources;
  const newer = prior.replace('run='+plan.run,'run='+newerRun(plan));
  const sources = await Promise.all([listing,candles,prior,newer].map(retrieve));
  return weatherSnapshot(plan,...sources);
}

function planForRow(row) {
  const cutoff=Date.parse(row?.asOf);
  requireValid(Number.isFinite(cutoff), 'Invalid weather cutoff');
  const plan=planFor(iso(cutoff).slice(0,10),row.features?.city);
  requireValid(cutoff===plan.now && row.ticker?.startsWith(plan.event+'-') &&
    Date.parse(row.close)>cutoff, 'Mismatched weather decision');
  return plan;
}

export function weatherSettlement(row, listing, now=Date.now()) {
  const plan=planForRow(row);
  const markets=verifiedListing(plan,listing);
  const chosen=markets.find(m=>m.ticker===row.ticker);
  requireValid(chosen && Date.parse(chosen.close_time)===Date.parse(row.close) &&
    ['strike_type','floor_strike','cap_strike'].every(k=>(chosen[k]??null)===row.features.strike[k]),
    'Weather contract changed since capture');
  if (markets.some(m=>m.status!=='finalized')) return null;
  const high=Number(chosen.expiration_value);
  requireValid(markets.every(m=>/^-?\d+(\.0+)?$/.test(m.expiration_value) && Number(m.expiration_value)===high),
    'Missing or conflicting exact weather settlement');
  let latest=-Infinity;
  for (const m of markets) {
    const settled=Date.parse(m.settlement_ts);
    requireValid(settled>=plan.day.end && settled>=Date.parse(m.close_time) && settled<=now,
      'Invalid weather settlement time');
    latest=Math.max(latest,settled);
    const inside=m.strike_type==='less' ? high<m.cap_strike : m.strike_type==='greater' ?
      high>m.floor_strike : high>=m.floor_strike && high<=m.cap_strike;
    requireValid(m.result===(inside?'yes':'no'),'Weather settlement disagrees with strike');
  }
  return {high,highSettledAt:iso(latest),settledAt:chosen.settlement_ts,outcome:Number(chosen.result==='yes')};
}

export async function settleWeather(row) {
  const plan=planForRow(row);
  if (Date.now()<Date.parse(row.close)) return null;
  const url=plan.sources[0];
  let listing=await retrieve(url);
  if (listing?.markets?.length===0) listing=await retrieve(url.replace('/markets?','/historical/markets?'));
  return weatherSettlement(row,listing);
}
