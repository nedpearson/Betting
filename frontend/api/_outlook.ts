// Owner-only daily high research. Build all external AI inputs from public data.
// Apply private error weights and high observations locally after public review.
import { blendForecast, highDistribution, MODEL_LABELS, yesProbability, type City, type Strike } from '../src/weatherOdds.js';
import type { metarCheck } from './_metarCheck.js';

const family:Record<string,string> = {
  ncep_nbm_conus:'ncep', ncep_hrrr_conus:'ncep', gfs_global:'ncep', gfs_seamless:'ncep',
  ecmwf_ifs025:'ecmwf', ecmwf_aifs025_single:'ecmwf', icon_global:'dwd', gem_global:'gem',
  jma_gsm:'jma', ukmo_global_deterministic_10km:'ukmo', meteofrance_arpege_world:'mf',
};
type StationCheck = Awaited<ReturnType<typeof metarCheck>>;
type Plan = {city:City, event:string, day:{start:number;end:number}};
type Observation = {obsLo:number; obsHi:number};
type Contract = Strike & {ticker:string};
type PublicReview = {summary:string; challenge:string};

// Include each producer only once in the blend so near-duplicate model variants
// cannot dominate by count. Retain within-producer forecast disagreement.
export function guidance(plan:Plan, feed:any, at:number, scores?:any) {
  if (!feed || !(plan.day.start<=at && at<plan.day.end) ||
      !Number.isFinite(feed.latitude) || !Number.isFinite(feed.longitude) ||
      Math.abs(feed.latitude-plan.city.lat)>.35 || Math.abs(feed.longitude-plan.city.lon)>.35) return null;
  const known = new Set(Object.values(MODEL_LABELS));
  const valid = Array.isArray(scores) ? scores.filter(s => known.has(s?.model) &&
    Number.isSafeInteger(s.days) && s.days>=10 && s.days<=30 &&
    Number.isFinite(s.high_mae) && s.high_mae>=0 && Number.isFinite(s.high_bias) &&
    Math.abs(s.high_bias)<=s.high_mae+1e-6 && scores.filter(r=>r?.model===s.model).length===1) : [];
  const estimate = highDistribution({ticker:plan.event, now:at, openMeteo:feed, minuteTemp:{scores:valid}});
  if (!estimate?.blend) return null;
  const models = estimate.models.filter(m => family[m.id] && m.max>=-130 && m.max<=145);
  const producers = [...new Set(models.map(m=>family[m.id]))];
  if (producers.length<3) return null;
  const groups = producers.map(id=>{
    const members = models.filter(m=>family[m.id]===id);
    const b = blendForecast(members, estimate.hoursLeft)!;
    return {...members[0], id, max:b.mu, mae:b.mae, spread:b.spread};
  });
  const mix = blendForecast(groups,estimate.hoursLeft)!;
  const variance = groups.reduce((sum,m)=>sum+(m.spread/m.mae)**2,0) /
    groups.reduce((sum,m)=>sum+1/(m.mae*m.mae),0);
  const sigma = Math.hypot(mix.sigma,0.6*Math.sqrt(variance));
  if (![sigma,mix.mu].every(Number.isFinite)) return null;
  return {mu:mix.mu, sigma, families:groups.length, models:models.length,
    weighted:models.filter(m=>valid.some(s=>s.model===m.label)).length,
    peaks:models.map(m=>m.id+' '+m.max.toFixed(2)+' F').join(', ')};
}

type Guidance = NonNullable<ReturnType<typeof guidance>>;
export function publicOutlookEvidence(plan:Plan, forecast:Guidance, metar:StationCheck, cutoff:number) {
  return [
    'Assess the public inputs for a remaining-day temperature forecast at '+plan.city.station+' for '+plan.event+
      ' as of '+new Date(cutoff).toISOString()+'. Climate day ends '+new Date(plan.day.end).toISOString()+
      '. Review the forecast horizon, units, model disagreement and available observations. The sampled high may miss peaks.',
    'Open-Meteo at station coordinates, GMT converted to the station climate day. Complete hourly coverage. Run times unknown. '+
      'Corrected peaks by model using default peak adjustments only: '+forecast.peaks+
      '. Grouped by '+forecast.families+' producers, remaining high mean '+forecast.mu.toFixed(2)+' F and sigma '+forecast.sigma.toFixed(2)+' F.',
    ...(metar ? ['Aviation Weather hourly and special reports for '+metar.station+' through '+new Date(metar.latest).toISOString()+
      '. Sampled high '+metar.high.toFixed(2)+' F across '+metar.count+' reports.'] : []),
  ];
}

export function outlookResult(input:{
  contracts:Contract[], forecast:Guidance|null, minute:Observation|null, station:Observation|null, metar:StationCheck,
  conflict:boolean, review:string, notes?:PublicReview, expired:boolean, at:number,
}) {
  const {contracts,forecast,minute,station,metar,conflict,review,notes,expired,at}=input;
  const hourly = metar && metar.latest<=at && at-metar.latest<90*60000 ? metar : null;
  const corroboration = station ? 'NWS' : hourly ? 'METAR' : null;
  const info = {method:'multi-model-v1', review, models:forecast?.models??0, families:forecast?.families??0,
    weighted:minute ? forecast?.weighted??0 : 0, corroboration, summary:notes?.summary??null, challenge:notes?.challenge??null};
  const hold = (status:string) => ({...info,status,brackets:[] as {ticker:string,yes:number}[]});
  if (expired) return hold('expired');
  if (conflict) return hold('conflict');
  if (!minute) return hold('missing_high');
  // An hourly high is a separate cross-check only and cannot replace a private high.
  if (!corroboration) return hold('missing_high');
  if ((station && (minute.obsHi<station.obsLo || minute.obsLo>station.obsHi)) ||
      (hourly && (hourly.high+0.5<minute.obsLo || hourly.high-0.5>minute.obsHi))) return hold('conflict');
  if (!forecast) return hold('missing_forecast');
  if (review!=='clear'||!notes) return hold('unreviewed');
  const dist={obsLo:minute.obsLo,obsHi:minute.obsHi,mu:forecast.mu,sigma:forecast.sigma};
  const brackets=contracts.map(c=>({ticker:c.ticker, yes:yesProbability(c,dist)!}));
  if (brackets.length!==6 || !brackets.every(b=>Number.isFinite(b.yes) && b.yes>=0 && b.yes<=1) ||
      Math.abs(brackets.reduce((sum,b)=>sum+b.yes,0)-1)>1e-6) return hold('missing_forecast');
  return {...info,status:'ready',brackets};
}
