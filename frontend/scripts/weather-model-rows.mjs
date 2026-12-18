// Refit day-ahead weather residuals independently of quotes and evaluation labels.
// Node 24+, optionally --use-env-proxy in managed environments.
// Regenerate constants offline: node scripts/weather-model-rows.mjs fit
// From frontend/, given a study directory D and the December --enrich caches:
//   node scripts/weather-history.mjs 2026-11-01 2026-11-30 D/nov
//   node scripts/weather-model-rows.mjs capture D
//   node scripts/weather-model-rows.mjs build D DEC_01_06 DEC_07_16
// "evaluate" in place of "build" uses the frozen September–October observations.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { CITIES, highDistribution, climateDay, cityForTicker, weatherPredictors, calibratedWeatherDist, weatherRawProbability, WEATHER_CALIBRATION_MODELS } from '../src/weatherOdds.ts';
import { schedule } from './weather-history.mjs';

const cities = [CITIES.nyc, CITIES.chi, CITIES.mia, CITIES.lax];
const HOUR = 3_600_000;
const iso = t => new Date(t).toISOString();
const dates = (first,last) => Array.from({length:1+(Date.parse(last)-Date.parse(first))/(24*HOUR)}, (_,i) => iso(Date.parse(first)+i*24*HOUR).slice(0,10));
const trainingDays = dates('2026-09-01','2026-10-29');
const newDays = dates('2026-11-01','2026-11-30');
const trainCutoff = Date.parse('2026-11-01T00:00:00Z');
const modelIDs = WEATHER_CALIBRATION_MODELS;
const kalshi = 'https://api.elections.kalshi.com/trade-api/v2';
const read = async path => JSON.parse(await readFile(path,'utf8'));
const save = (path,data) => writeFile(path,JSON.stringify(data)+'\n');
function cycle(day) { return iso(Date.parse(day)-6*HOUR).slice(0,16); }
function url(day) {
  const lat = cities.map(c => c.lat).join(','), lon = cities.map(c => c.lon).join(',');
  return `https://single-runs-api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&hourly=temperature_2m&models=${modelIDs.join(',')}&run=${cycle(day)}&temperature_unit=fahrenheit&timezone=GMT`;
}
async function cache(path, source, delayMs=0) {
  try {
    const saved = await read(path);
    if (saved.source === source) return saved.data;
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (delayMs) await wait(delayMs);
  for (let attempt=0; ; attempt++) {
    try {
      const res = await fetch(source,{signal:AbortSignal.timeout(25000)});
      const data = await res.json();
      if (!res.ok && !(res.status===400 && data.reason?.includes('requested model run is not available')))
        throw Error('HTTP '+res.status+' '+source);
      await save(path,{source,fetchedAt:iso(Date.now()),data});
      return data;
    } catch(e) {
      if (attempt >= 4) throw e;
      await wait(1000 * 2**attempt);
    }
  }
}

async function queue(items, fn, size) {
  const list = [...items];
  const failures = [];
  await Promise.all(Array.from({length:size}, async () => {
    while (list.length) {
      const item = list.shift();
      try { await fn(item); } catch (e) { failures.push(e); }
    }
  }));
  if (failures.length) throw new AggregateError(failures, 'Archive capture incomplete. Retry to resume from cached files.');
}

export async function capture(dir) {
  await mkdir(dir,{recursive:true});
  const cutoff = await cache(join(dir,'cutoff.json'),kalshi+'/historical/cutoff');
  const archive = Date.parse(cutoff.market_settled_ts);
  if (!Number.isFinite(archive)) throw Error('Missing historical cutoff');
  await Promise.all([
    queue([...trainingDays,...newDays], day => cache(join(dir,day+'.json'),url(day)),3),
    queue(trainingDays.flatMap(day => cities.map(city => schedule(day,city))), async plan => {
      const path = join(dir,plan.event+'.json');
      const endpoint = historical => kalshi+(historical?'/historical':'')+'/markets?event_ticker='+plan.event+'&limit=100';
      const historical = plan.day.end < archive;
      const data = await cache(path,endpoint(historical),550);
      if (!data.markets?.length) await cache(path,endpoint(!historical));
    },2),
  ]);
}

const check = (ok, why) => { if (!ok) throw Error(why); };
const average = a => a.reduce((x,y) => x+y, 0)/a.length;
function median(a) {
  const sorted = [...a].sort((x,y)=>x-y);
  const j = Math.floor(sorted.length/2);
  return sorted.length%2 ? sorted[j] : (sorted[j-1]+sorted[j])/2;
}

// Fixed choices made before evaluating holdout data. Huber location, 1.5 MAD-
// based standard deviations. The one-degree scale floor matches whole °F labels.
function huber(values) {
  let center = median(values);
  const scale = Math.max(1,1.4826*median(values.map(x=>Math.abs(x-center))));
  const cap = 1.5*scale;
  for (let i=0;i<20;i++) center += average(values.map(x=>Math.max(-cap,Math.min(cap,x-center))));
  return {center,scale};
}

export function fitWeather(training) {
  const priorDays = 14;
  const seen = new Set();
  let latest = -Infinity;
  const groups = Object.fromEntries(cities.map(c=>[c.key,[]]));
  for (const row of training) {
    const {day,city,event,run,asOf,settledAt,high,provider,highs} = row;
    check(trainingDays.includes(day) && cities.some(c=>c.key===city), 'Training day or city outside study');
    const plan = schedule(day,CITIES[city]), settled = Date.parse(settledAt);
    check(plan.event === event && !seen.has(event), 'Unexpected or duplicate event');
    check(run === cycle(day)+'Z' && Date.parse(asOf) === plan.now &&
      plan.now-Date.parse(run) >= 10*HOUR && plan.day.end <= settled && settled < trainCutoff, 'Invalid training chronology');
    check(provider === 'The Weather Company' && Number.isInteger(high), 'Bad settlement source or figure');
    seen.add(event);
    latest = Math.max(latest,settled);
    const x = weatherPredictors(modelIDs.map(id=>({ id, max:highs[id], bias:0 })));
    check(x,'Missing training maximum');
    groups[city].push({error:high-x.mean, spread2:x.spread2});
  }
  check(Object.values(groups).every(g=>g.length>=10),'Insufficient station coverage');
  const pooled = huber(Object.values(groups).flat().map(r=>r.error)).center;
  const params = {};
  let cross = 0, sumSquares = 0;
  for (const [city,group] of Object.entries(groups)) {
    const n = group.length;
    const {center,scale} = huber(group.map(r=>r.error));
    const bias = (n*center+priorDays*pooled)/(n+priorDays);
    // Winsorize errors at three robust SDs. Limit leverage of an isolated
    // extreme disagreement when estimating the pooled variance slope.
    const squares = group.map(r=>Math.min((r.error-bias)**2,9*scale**2));
    const spread = group.map(r=>r.spread2);
    const spreadLimit = 4*Math.max(1,median(spread));
    const bounded = spread.map(x=>Math.min(spreadLimit,x));
    const yBar=average(squares), xBar=average(bounded);
    for (let i=0;i<n;i++) {
      cross += (bounded[i]-xBar)*(squares[i]-yBar);
      sumSquares += (bounded[i]-xBar)**2;
    }
    params[city] = {n,bias,variance:yBar*n/(n-1),meanSpread2:average(spread)};
  }
  const stations = Object.values(params);
  const pooledVariance = stations.reduce((s,c)=>s+c.variance*(c.n-1),0)/(training.length-stations.length);
  for (const c of stations) c.variance = ((c.n-1)*c.variance + priorDays*pooledVariance)/(c.n-1+priorDays);
  // Shrink a noisy pooled slope halfway toward constant variance.
  const spreadSlope = sumSquares>0 ? Math.min(1, Math.max(0,cross/(2*sumSquares))) : 0;
  return { cutoff:iso(trainCutoff), lastSettlement:iso(latest), cycleUTC:18, priorDays, spreadSlope, cities:params };
}

function archivedModels(plan, weather, prior = false) {
  const {city,day,now,event} = plan;
  const cycleTime = prior ? plan.run : cycle(day.date);
  const h = weather?.hourly;
  check(h?.time?.[0]===cycleTime && weather.utc_offset_seconds===0 &&
    now-Date.parse(cycleTime+'Z') >= 10*HOUR, 'Wrong or unavailable forecast vintage');
  check(Math.abs(weather.latitude-city.lat)<0.3 && Math.abs(weather.longitude-city.lon)<0.3, 'Wrong forecast location');
  const t = Array.from({length:24}, (_,i)=>iso(day.start+i*HOUR).slice(0,16));
  const hourly = {time:t};
  for (const id of modelIDs) {
    const key='temperature_2m_'+id;
    hourly[key]=t.map(s=>h[key]?.[h.time.indexOf(s)]);
    check(weather.hourly_units?.[key]==='°F' && hourly[key].every(Number.isFinite), 'Incomplete hourly forecast for '+id);
  }
  const model = highDistribution({ticker:event,now,openMeteo:{hourly}});
  check(model?.models.length===3, 'Missing baseline model inputs');
  return model.models;
}

function location(data, city) {
  const i = cities.findIndex(c=>c.key===city.key);
  const weather = data[i];
  check(weather && (weather.location_id??0)===i,'Missing location or 18 UTC run');
  return weather;
}
const provider = 'The Weather Company';
function sameSource(markets,event) {
  return markets?.length && markets.every(m=>m.event_ticker===event && m.rules_primary?.includes(provider));
}
export async function trainingData(dir) {
  const observations=[], excluded=[];
  let providerChecked=0;
  for (const day of trainingDays) {
    const forecast = await read(join(dir,day+'.json')).catch(e=>{
      if (e.code==='ENOENT') return null;
      throw e;
    });
    check(!forecast || forecast.source===url(day),'Unexpected training archive URL');
    for (const city of cities) {
      const plan=schedule(day,city), event=plan.event;
      const listing=await read(join(dir,event+'.json'));
      try {
        const markets=listing.data.markets;
        check(sameSource(markets,event),'Different settlement provider');
        providerChecked++;
        const figures = markets.map(m=>m.expiration_value);
        check(markets.every(m=>m.status==='finalized') && new Set(figures).size===1,
          'Pending or conflicting settlement values');
        check(/^-?\d+(\.0+)?$/.test(figures[0]), 'No exact whole-degree settlement value');
        const settled=Math.max(...markets.map(m=>Date.parse(m.settlement_ts)));
        check(settled>=plan.day.end && settled<trainCutoff, 'Settlement outside training window');
        check(forecast,'Forecast snapshot missing from local archive');
        if (forecast.data.error) throw Error(forecast.data.reason ?? 'Missing 18 UTC run');
        const models=archivedModels(plan,location(forecast.data,city));
        const highs=Object.fromEntries(models.map(m=>[m.id,Number((m.max-m.bias).toFixed(4))]));
        observations.push({day,city:city.key,event,run:cycle(day)+'Z',asOf:iso(plan.now),highs,high:Number(figures[0]),
          settledAt:iso(settled),provider,forecastURL:forecast.source,settlementURL:listing.source});
      } catch(e) { excluded.push({event,reason:e.message,forecastURL:url(day)}); }
    }
  }
  return {cutoff:iso(trainCutoff),providerChecked,observations,excluded};
}

const trainingFile = new URL('./weather-training.json',import.meta.url);
const fitFile = new URL('../src/weatherCalibration.ts',import.meta.url);
async function writeFit(training) {
  const fit = fitWeather(training.observations);
  const source = '// Generated by node scripts/weather-model-rows.mjs fit. No evaluation-market inputs.\n'+
    "import type { WeatherCalibration } from './weatherOdds.js';\n"+
    'export const WEATHER_CALIBRATION: WeatherCalibration = '+JSON.stringify(fit,null,2)+';\n';
  await writeFile(fitFile,source);
  return fit;
}

// Read the fixed cohort from weather-history.mjs. Forecast-only inputs are
// constructed without the market's result, candle values or settlement price.
export async function evaluationRows(root, dirs, fit) {
  const rows=[], excluded=[], cohorts=[];
  const seen = new Set();
  for (const dir of dirs) {
    const base=await read(join(dir,'rows.json'));
    const selection=await read(join(dir,'selection.json'));
    const cohort={start:selection.start,end:selection.end,baseline:base.length,paired:0,providerChecked:0};
    cohorts.push(cohort);
    excluded.push(...selection.excluded.map(x=>({...x,stage:'baseline'})));
    for (const row of base) {
      const city=cityForTicker(row.ticker);
      const {date}=climateDay(row.ticker,city);
      const plan=schedule(date,city), {event}=plan;
      check(!seen.has(event),'Duplicate evaluation event');
      seen.add(event);
      check(plan.now===Date.parse(row.asOf) && plan.now>Date.parse(fit.cutoff) &&
        Date.parse(fit.lastSettlement)<Date.parse(fit.cutoff),'Evaluation overlaps training');
      const original=await read(join(dir,'raw',event+'.json'));
      const markets=original.data[0].markets;
      check(sameSource(markets,event),'Different evaluation settlement provider');
      cohort.providerChecked++;
      const contract=markets.find(m=>m.ticker===row.ticker);
      const strike={strike_type:contract.strike_type,floor_strike:contract.floor_strike??null,cap_strike:contract.cap_strike??null};
      const priorModels=archivedModels(plan,original.data[2],true);
      let newer, source;
      if (newDays.includes(date)) {
        const blob=await read(join(root,'history',date+'.json'));
        check(blob.source===url(date),'Wrong 18 UTC forecast request');
        source=blob.source;
        newer=blob.data[cities.indexOf(city)];
      } else {
        const extra=await read(join(dir,'raw',event+'.extra.json'));
        source=extra.urls[0]; newer=extra.data[0];
      }
      let models;
      try { models=archivedModels(plan,newer); }
      catch(e) { excluded.push({event,stage:'18 UTC forecast',reason:e.message}); continue; }
      const dist=calibratedWeatherDist(models,city.key,fit);
      const raw=weatherRawProbability(strike,dist);
      check(Number.isFinite(raw),'Missing recalibrated probability');
      const features={strike,city:city.key,models,priorModels,run:cycle(date)+'Z',priorRun:plan.run+'Z',dist};
      // Separate labels for the exploratory rolling check. A city-day becomes
      // available for later forecasts only once every bracket has finalized.
      const values = markets.map(m => m.expiration_value);
      const highSettledAt = iso(Math.max(...markets.map(m => Date.parse(m.settlement_ts))));
      check(markets.every(m => m.status === 'finalized') && new Set(values).size === 1 &&
        /^-?\d+(\.0+)?$/.test(values[0]) && Date.parse(highSettledAt) >= Date.parse(row.settledAt),
        'Missing exact settled high ' + event);
      rows.push({...row,raw,features,high:Number(values[0]),highSettledAt,sources:[...new Set([...row.sources,source])]});
      cohort.paired++;
    }
  }
  const audit={trainingCutoff:fit.cutoff,lastTrainingSettlement:fit.lastSettlement,
    trainingDaysByCity:Object.fromEntries(Object.entries(fit.cities).map(([name,c])=>[name,c.n])),
    firstCutoff:iso(Math.min(...rows.map(r=>Date.parse(r.asOf)))),provider,cohorts,excluded,
    timing:'Previous-day 18 UTC run, 10–13 hours before the decision. Original model used 12 UTC. Initialization is recorded, exact release timestamps are unavailable.'};
  await save(join(root,'weather.json'),rows);
  await writeFile(join(root,'weather-audit.json'),JSON.stringify(audit,null,2)+'\n');
  console.log(cohorts);
}

async function main(command, root, ...december) {
  if (command==='fit') return writeFit(await read(trainingFile));
  check(root && ['capture','train','build','evaluate'].includes(command),
    'Usage: node scripts/weather-model-rows.mjs fit | capture DIR | train DIR | build DIR DEC_DIR... | evaluate DIR DEC_DIR...');
  const dir=join(root,'history');
  if (command==='capture') return capture(dir);
  const training = command==='evaluate' ? await read(trainingFile) : await trainingData(dir);
  const fit = await writeFit(training);
  if (command!=='evaluate') {
    // Keep each real day's source observations on one line in version control.
    await writeFile(trainingFile, JSON.stringify(training).replaceAll('},{','},\n{')+'\n');
  }
  if (command!=='train') await evaluationRows(root,[join(root,'nov'),...december],fit);
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) await main(...process.argv.slice(2));
