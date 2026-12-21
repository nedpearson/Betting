// Manual owner research only. The public review never receives the private
// observation, the derived private scores, a credential, or an account field.
import { CITIES, climateDay, highDistribution, runningHigh, yesProbability, type City } from '../src/weatherOdds.js';
import { analyze, MODEL, PROMPT_VERSION, reviewGate } from './_astra.mjs';
import { minuteHighCheck } from '../src/minuteEvidence.js';
import { minuteTempSnapshot } from './_weatheredge.js';
import { guidance, publicOutlookEvidence, outlookResult } from './_outlook.js';
import { metarCheck } from './_metarCheck.js';
import { openMeteoUrl, readStationDay, stationCoverage } from './_weather_odds.js';
import { digest, iso, ladder } from './_weatherLadder.mjs';
import { captureDepth } from '../scripts/forward-depth.mjs';

const dateStamp = (s: unknown) => typeof s === 'string' && /(Z|[+-]\d\d:\d\d)$/.test(s) ? Date.parse(s) : NaN;
const month = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
function localDay(city: City, now: number) {
  // Climate day is fixed local standard time, including after UTC midnight.
  const d = new Date(now + city.lstOffset * 3600000);
  const event = city.series + '-' + iso(+d).slice(2, 4) + month[d.getUTCMonth()].toUpperCase() + iso(+d).slice(8, 10);
  return { city, event, day: climateDay(event, city)!,
    dateLabel: month[d.getUTCMonth()] + ' ' + d.getUTCDate() + ', ' + d.getUTCFullYear() };
}
type Plan = ReturnType<typeof localDay>;
const liquid = (book: any, at: number) => {
  const t = dateStamp(book?.observedAt);
  return t <= at && at - t < 5000 && book?.yes?.size >= 1 && book?.no?.size >= 1;
};

async function read(url: string) {
  const r = await fetch(url, { cache:'no-store', credentials:'omit', redirect:'error', signal:AbortSignal.timeout(8000),
    headers:{ Accept:'application/geo+json, application/json', 'User-Agent':'Betting public research (https://github.com/nedpearson/Betting)' } });
  if (!r.ok) throw Error();
  return r.json();
}

function currentHigh(plan: Plan, data: any, at: number) {
  const o = data?.observation, t = dateStamp(o?.time), received = dateStamp(data?.retrieved);
  if (data?.station !== plan.city.station || o?.day !== plan.day.date ||
      !(plan.day.start <= t && t <= received && received <= at && at - received < 90000 &&
        at - t < (plan.city.key === 'nyc' ? 90 : 20) * 60000) ||
      !Number.isFinite(o.high_f) || !Number.isFinite(o.temperature_f) || o.high_f < o.temperature_f) return null;
  // The private feed's sampled 12-hour range is not a daily forecast. Compare
  // persistence of the measured high alone, including the existing rounding model.
  const high = runningHigh([], {observation:{day:o.day, high_f:o.high_f}}, plan.day.date);
  return high && {time:iso(t), obsLo:high.lo, obsHi:high.hi};
}

function publicModel(plan: Plan, station: Awaited<ReturnType<typeof readStationDay>> | null, hourly: any, now: number) {
  if (stationCoverage(plan.city,plan.day,now,station).status !== 'complete') return null;
  const m = highDistribution({ticker:plan.event,now,nwsObservations:station?.body,nwsHourly:hourly});
  if (!m?.blend || !m.running || !m.current || !m.forecast_inputs.nws_updated_at) return null;
  return m;
}

async function capture(req: any, city: City, key: string, sweep:boolean) {
  const started = Date.now(), plan = localDay(city, started);
  const close = plan.day.end - 60000;
  if (started >= close) throw Error();
  const listingUrl = 'https://external-api.kalshi.com/trade-api/v2/markets?event_ticker=' + plan.event + '&limit=100';
  const [listing, station, hourly, mt, ensemble, metar] = await Promise.all([
    read(listingUrl), readStationDay(city,plan.day).catch(() => null),
    read('https://api.weather.gov/gridpoints/'+city.grid+'/forecast/hourly').catch(() => null),
    minuteTempSnapshot(req,city.key),
    sweep ? read(openMeteoUrl(city)).catch(()=>null) : null,
    sweep ? metarCheck(city,plan.day,started) : null,
  ]);
  const contracts = ladder(plan, listing), rulesHash = digest(contracts);
  const cutoff = Date.now();
  const active = (data:any, now:number) => now < close && data.markets.every((m:any) =>
    m.status === 'active' && !m.result && !m.settlement_ts && !m.expiration_value && dateStamp(m.open_time) <= now);
  if (!active(listing,cutoff)) throw Error();
  const model = publicModel(plan, station, hourly, cutoff);
  // Freeze the forecast before review. Limit review to a single public input
  // set for all six mutually exclusive brackets and require a usable response.
  const nwsInput = model && { domain:'weather', evidence:[
    'Review the public daily-high model for ' + plan.event + ' at ' + iso(cutoff) + '. Station ' + city.station +
    '. Climate day ' + iso(plan.day.start) + ' to ' + iso(plan.day.end) + '. Evaluate input fitness only.',
    'NWS latest ' + model.current!.f + ' F at ' + model.current!.time + '. Running high interval in F ' +
      model.dist.obsLo + ' to ' + model.dist.obsHi + '. Forecast issued ' + model.forecast_inputs.nws_updated_at +
      '. Remaining peak mean and sigma in F ' + model.dist.mu + ', ' + model.dist.sigma + '.',
    'Whole-degree settlement. Measured high and remaining peak combine by maximum. ' + contracts[0].rules,
  ] };
  // Keep the original single-station study and its prompt reproducible.
  // The sweep is a separately versioned experiment. Private data never
  // selects the prompt or supplies any of the numbers sent to Astra.
  const publicForecast = sweep ? guidance(plan,ensemble,cutoff) : null;
  const input = publicForecast && (model || metar) ? {domain:'weather',evidence:[
    ...publicOutlookEvidence(plan,publicForecast,metar,cutoff),
    ...(nwsInput?.evidence ?? ['Settlement requires the maximum through close. '+contracts[0].rules]),
  ]} : nwsInput;
  const analysis = input ? await analyze(input, key) : null;
  const reviewed = Date.now();
  const [latest,books] = await Promise.all([read(listingUrl),Promise.all(contracts.map(c => captureDepth(c.ticker)))]);
  const at = Date.now();
  if (!(started <= cutoff && cutoff <= reviewed && reviewed <= at && at-started < 90000) ||
      digest(ladder(plan,latest)) !== rulesHash || !active(latest,at)) throw Error();
  const fresh = model && publicModel(plan,station,hourly,at) && Math.floor(cutoff/3600000) === Math.floor(at/3600000);
  const review = !model ? 'public_inputs_missing' : !analysis?.review ? analysis?.code || 'unavailable'
    : !fresh ? 'expired' : analysis.review.flag;
  const reviewedModel = review === 'clear' && fresh && analysis?.review ? model : null;
  const checked = minuteHighCheck(mt, city.key, at);
  const conflict = !!checked && checked.report !== null && checked.report !== checked.rounded;
  const minute = checked && !conflict ? currentHigh(plan, mt, at) : null;
  // Disjoint running-high ranges are a conflict. No averaging away disagreement.
  const overlap = minute && reviewedModel && minute.obsHi >= reviewedModel.dist.obsLo! && minute.obsLo <= reviewedModel.dist.obsHi!;
  const expired = Math.floor(cutoff/3600000)!==Math.floor(at/3600000) || !!(model && !fresh);
  const outlook = sweep ? outlookResult({
    contracts, minute, conflict, expired, at, metar,
    station:model ? {obsLo:model.dist.obsLo!,obsHi:model.dist.obsHi!} : null,
    // Freeze the projection window at the pre-review cutoff. Only the original
    // private station scores, if available, can change its error weights.
    forecast:publicForecast ? guidance(plan,ensemble,cutoff,minute ? mt?.scores : null) : null,
    review:expired ? 'expired' : analysis?.review?.flag ?? analysis?.code ?? 'public_inputs_missing',
    notes:analysis?.review,
  }) : null;
  const records = contracts.map((c, i) => {
    const book = books[i], paired = liquid(book,at);
    return {
      type:'decision', ticker:c.ticker, asOf:iso(at), close:c.close, rulesHash, station:city.station,
      version:sweep?'weather-outlook-v1':'weather-comparison-v1', model:MODEL, prompt:PROMPT_VERSION, review,
      ...(outlook && {outlookReview:outlook.review,outlookStatus:outlook.status}),
      publicInputHash:input ? digest(input) : null, reviewedAt:analysis?.review ? iso(reviewed) : null,
      minuteAt:minute?.time ?? null, quoteAt:paired ? book.observedAt : null,
      yesBid:paired ? Math.round((1-book.no.ask)*10000)/10000 : null, yesAsk:paired ? book.yes.ask : null,
      probs:{
        ...(outlook && {outlook:outlook.brackets[i]?.yes ?? null}),
        minutetemp:minute ? yesProbability(c,{obsLo:minute.obsLo,obsHi:minute.obsHi,mu:null,sigma:1}) : null,
        astra:reviewedModel ? yesProbability(c,reviewedModel.dist) : null,
        hybrid:overlap ? yesProbability(c,{...reviewedModel!.dist,obsLo:minute!.obsLo,obsHi:minute!.obsHi}) : null,
      },
    };
  });
  return {event:plan.event, station:city.station, asOf:iso(at), review, records, ...(outlook && {outlook}), ...(conflict && {minuteConflict:true})};
}

export async function matchedCapture(req: any, res: any, env = process.env) {
  const name = req.query?.city;
  if (typeof name !== 'string' || !['nyc','chi','mia','lax'].includes(name)) return res.status(400).json({error:'Unsupported city'});
  const mode = req.query?.mode;
  if (mode !== undefined && mode !== 'outlook') return res.status(400).json({error:'Unsupported study'});
  const key = reviewGate(req,res,env);
  if (!key) return;
  try { return res.status(200).json(await capture(req,CITIES[name],key,mode==='outlook')); }
  catch { return res.status(502).json({error:'No capture. Current contracts or their settlement terms could not be verified.'}); }
}
