// Private prospective diagnostics. GET-only public market readers, no accounts,
// prompts, alerts, recommendation output or route to an exchange order.
import { CITIES, localDay, minuteCities } from '../src/weatherOdds.js';
import { captureDepth, supportedFill } from '../scripts/forward-depth.mjs';
import { minuteStore } from './_minute_store.js';
import { paperSettlement } from './_paper_settlement.js';
import { weatherOdds } from './_weather_odds.js';

type Plan = ReturnType<typeof localDay>;
type State = 'NO_FEED'|'NO_HIGH'|'NO_QUOTES'|'HOLD'|'NO_DEPTH'|'OK'|'ERROR';
type Ticket = {
  name:'minute'|'market'|'gap'; ticker:string; side:'YES'|'NO';
  priceTicks:number; feeTicks:number; prob:number; closeAt:string;
};
type Scan = {state:State; observedAt:string|null; tickets:Ticket[]};
const price = (v:number) => Number.isFinite(v) && v>0 && v<1;
const recent = (t:number, now:number, max:number) => t<=now && now-t<max;
const observationTTL = (plan:Plan) => (plan.city.key==='nyc' ? 90 : 20)*60000;

async function collect(event:string, token:unknown) {
  const headers = typeof token==='string' ? {'x-vercel-oidc-token':token} : {};
  let data:any;
  // A failed book can still have verified station telemetry.
  await weatherOdds({method:'GET',headers,query:{ticker:event}},{
    setHeader(){}, status(code:number) {
      return {json(body:any){ if (code===200 || code===502) data=body; }};
    },
  },true);
  return data;
}

function twoSided(c:any) {
  return c?.status==='active' && [c.yes_bid,c.yes_ask,c.no_bid,c.no_ask].every(price) &&
    c.yes_bid<c.yes_ask && Math.abs(1-c.yes_bid-c.no_ask)<1e-8 && Math.abs(1-c.no_bid-c.yes_ask)<1e-8;
}

function choose(data:any, plan:Plan, now:number, ahead:boolean) {
  const model=data?.model;
  if (data?.event!==plan.event || data.city?.station!==plan.city.station || data.climate_day?.date!==plan.day.date ||
      data.terms_verified!==true || data.minute_hold || !model?.forecast ||
      !recent(Date.parse(data.quotes_fetched_at),now,15000) ||
      !Array.isArray(data.contracts) || data.contracts.length!==6) return null;
  if (ahead ? !(now<plan.day.start && model.minute_adjusted_models>0 && !model.current && !model.running_high)
    : !(data.minute_board && model.readings==='minuteTemp' && model.current?.source==='minuteTemp' &&
      Date.parse(model.current.time)===Date.parse(data.minute_station?.time) &&
      !model.minute_high_conflict && !model.public_high_conflict)) return null;
  // Select before seeing depth. Use a common bracket, nearest a 50/50 book,
  // so the benchmark and model are evaluated against the same settlement.
  return data.contracts.filter((c:any)=>twoSided(c) && c.conflict===false &&
    c.ticker.startsWith(plan.event+'-') && Date.parse(c.close_time)===plan.day.end-60000 &&
    Number.isFinite(c.model_yes) && c.model_yes>=0 && c.model_yes<=1 && price(c.market_yes))
    .sort((a:any,b:any)=>Math.abs(a.market_yes-.5)-Math.abs(b.market_yes-.5) || a.ticker.localeCompare(b.ticker))[0];
}

function simulate(c:any, depth:any) {
  const tickets:Ticket[]=[];
  for (const name of ['minute','market','gap'] as const) {
    const p=name==='market' ? c.market_yes : c.model_yes;
    const side = name==='gap' ? (p>c.market_yes ? 'YES' : 'NO') : p>.5 ? 'YES' : 'NO';
    if (name!=='gap' && p===.5) continue;
    const yes=side==='YES', prob=yes?p:1-p, ask=yes?c.yes_ask:c.no_ask;
    if (!supportedFill(depth,yes?'yes':'no',ask)) continue;
    const priceTicks=Math.round(ask*10000);
    const feeTicks=100*Math.ceil(7*priceTicks*(10000-priceTicks)/1e8);
    const cost=priceTicks+feeTicks+50;
    // Match weatherConflict's tolerance at the inclusive 90% cutoff. A
    // midpoint can land one floating-point step below its exact decimal value.
    if (cost>=10000 || (name==='gap' && (prob*10000-cost<300-1e-8 ||
      (yes ? c.market_yes<=.1+1e-10 : c.market_yes>=.9-1e-10)))) continue;
    tickets.push({name,ticker:c.ticker,side,priceTicks,feeTicks,prob,closeAt:c.close_time});
  }
  return tickets;
}

export async function minuteScan(city:typeof minuteCities[number], token:unknown,
  read=collect, depth=captureDepth, clock=Date.now):Promise<Scan> {
  const today=localDay(CITIES[city],clock());
  let plan=today, data=await read(plan.event,token);
  const point=data?.minute_station, now=clock();
  let observedAt:string|null=null;
  const skip=(state:State):Scan=>({state,observedAt,tickets:[]});
  // This validated report arrived after the date changed. It can advance
  // the outage clock, but never a high, a model run, a quote or a fill.
  const rollover = data?.minute_rollover_at;
  if (!point && data?.event===today.event && data.city?.station===today.city.station &&
      now>=today.day.start && now<today.day.end && typeof rollover==='string' &&
      /(?:Z|[+-]\d\d:\d\d)$/.test(rollover) && Date.parse(rollover)<today.day.start &&
      recent(Date.parse(rollover),now,observationTTL(today))) {
    observedAt=rollover;
    return skip('HOLD');
  }
  if (data?.event!==plan.event || data.city?.station!==plan.city.station ||
      !Number.isFinite(point?.temperature_f) || point.day!==plan.day.date ||
      !recent(Date.parse(point.time),now,observationTTL(plan)) || Date.parse(point.time)<plan.day.start ||
      now>=plan.day.end) return skip('NO_FEED');
  observedAt=point.time;
  if (!Number.isFinite(point.high_f) || point.high_f<point.temperature_f) return skip('NO_HIGH');
  // Only roll forward in the last six hours when the complete current
  // ladder has no usable two-sided prices. Never carry today's high forward.
  const ahead=plan.day.end-now<=6*3600000 && data.terms_verified===true &&
    data.contracts?.length===6 && !data.contracts.some(twoSided);
  if (ahead) {
    plan=localDay(plan.city,plan.day.end);
    data=await read(plan.event,token);
  }
  if (!data?.contracts?.some(twoSided)) return skip('NO_QUOTES');
  const selected=choose(data,plan,clock(),ahead);
  if (!selected) return skip('HOLD');
  const at=clock(), book=await depth(selected.ticker), done=clock();
  if (!recent(Date.parse(data.quotes_fetched_at),done,15000) || done>=today.day.end ||
      !recent(Date.parse(point.time),done,observationTTL(today)) || done>=Date.parse(selected.close_time)) return skip('HOLD');
  const stamp=Date.parse(book?.observedAt ?? '');
  if (!(stamp>=at && stamp<=done && done-at<=5000)) return skip('NO_DEPTH');
  const tickets=simulate(selected,book);
  return {state:tickets.length?'OK':'NO_DEPTH',observedAt,tickets};
}

export async function minuteWorker(req:any,res:any) {
  const token=req.body?.minuteToken;
  if (req.method!=='POST' || process.env.VERCEL_ENV!=='production' || req.headers?.host!=='betting.bridgebox.ai' ||
      typeof token!=='string' || !/^[0-9a-f]{64}$/.test(token) || Object.keys(req.body).length!==1)
    return res.status(403).json({ok:false});
  let run;
  try { run=await minuteStore('begin',{token}); }
  catch { return res.status(403).json({ok:false}); }
  try {
    if (!minuteCities.includes(run.city) || !run.runId || !Array.isArray(run.pending)) throw Error();
    const [scan,results]=await Promise.all([
      minuteScan(run.city,req.headers['x-vercel-oidc-token']).catch(()=>({state:'ERROR',observedAt:null,tickets:[]})),
      Promise.all(run.pending.slice(0,2).map(async (ticker:string)=>{
        const outcome=await paperSettlement(ticker,Date.now());
        return outcome && {ticker,outcome};
      })),
    ]);
    const saved=await minuteStore('save',{runId:run.runId,...scan,results:results.filter(Boolean)});
    if (saved.ok!==true) throw Error();
    return res.status(200).json({ok:true});
  } catch { return res.status(503).json({ok:false}); }
}
