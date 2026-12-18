// Additional read-only context. No inputs from the market settlement or any
// observations in the target climate day are needed to construct this evidence.
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { modelMaxes, blendForecast, MODEL_LABELS } from '../src/weatherOdds.ts';

const HOUR = 3600000;
const minute = t => new Date(t).toISOString().slice(0, 16);
const GLOBAL = ['gfs_global', 'ecmwf_ifs025', 'icon_global'];
const REGIONAL = 'ncep_hrrr_conus';
const METAR = 'https://mesonet.agron.iastate.edu/cgi-bin/request/asos.py';
export function extraURLs({city, now, run}) {
  const cycle = minute(Date.parse(run + 'Z') + 6 * HOUR);
  const forecast = models => `https://single-runs-api.open-meteo.com/v1/forecast?latitude=${city.lat}&longitude=${city.lon}&hourly=temperature_2m&models=${models}&run=${cycle}&temperature_unit=fahrenheit&timezone=GMT`;
  const station = city.station.slice(1);
  const hours = `sts=${minute(now - 8 * HOUR)}Z&ets=${minute(now - 2 * HOUR)}Z`;
  return [forecast(GLOBAL.join(',')), forecast(REGIONAL),
    `${METAR}?station=${station}&data=metar&data=tmpf&${hours}&tz=Etc/UTC&format=onlycomma&latlon=no&elev=no&missing=M&trace=T&direct=no&report_type=3`];
}

async function getExtra(url) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
      if (res.status === 400) return null; // Some archived cycles are unavailable.
      if (res.ok) {
        if (!url.startsWith(METAR)) return await res.json();
        const text = await res.text();
        if (text.startsWith('station,valid,metar,tmpf')) return text;
      }
    } catch { /* Retry, then record absence without altering the baseline cohort. */ }
    await wait(1200 * 2 ** attempt);
  }
  return null;
}

export async function extraSnapshot(dir, plan) {
  const path = join(dir, 'raw', plan.event + '.extra.json');
  const urls = extraURLs(plan);
  try {
    const saved = JSON.parse(await readFile(path, 'utf8'));
    if (JSON.stringify(saved.urls) !== JSON.stringify(urls)) throw Error('Unexpected evidence sources');
    return saved;
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  await wait(1100); // Space Iowa Environmental Mesonet requests.
  const data = await Promise.all(urls.map(getExtra));
  const saved = { urls, data, fetchedAt: new Date().toISOString() };
  await writeFile(path, JSON.stringify(saved));
  return saved;
}

// The archive's valid time and raw METAR station/time group must agree.
// Keep only routine, uncorrected reports from before a two-hour release buffer.
export function stationReadings(csv, station, now) {
  const readings = [];
  if (typeof csv !== 'string') return readings;
  for (const line of csv.split(/\r?\n/).slice(1)) {
    const [code, valid, report, temp] = line.split(',');
    if ('K' + code !== station || !/^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(valid)) continue;
    const t = Date.parse(valid.replace(' ', 'T') + 'Z');
    const group = valid.slice(8,10) + valid.slice(11,13) + valid.slice(14,16) + 'Z';
    if (!(t >= now-8*HOUR && t <= now-2*HOUR) || !report?.startsWith(station+' '+group+' ') ||
      /\bCOR\b/.test(report) || !/^-?\d+(\.\d+)?$/.test(temp)) continue;
    const f = Number(temp);
    // Check the archive's decoded temperature against the actual METAR T group.
    const raw = /\bT([01])(\d{3})[01]\d{3}\b/.exec(report);
    if (!raw || Math.abs(f - (32 + (raw[1] === '1' ? -1 : 1) * Number(raw[2]) * 0.18)) > 0.55) continue;
    readings.push({ t, f });
  }
  return readings.sort((a,b) => a.t-b.t);
}

function stationEvidence({ city, now }, csv) {
  const readings = stationReadings(csv, city.station, now);
  if (!readings.length) return 'No matching buffered prior-day ASOS temperature report was available.';
  const latest = readings.at(-1), first = readings[0];
  const trend = readings.length > 1 ? ` Earlier it was ${first.f.toFixed(1)} °F, ${((latest.t-first.t)/HOUR).toFixed(1)} hours before that.` : '';
  return `Prior-day ${city.station} ASOS via Iowa Environmental Mesonet. The last of ${readings.length} routine METARs passing a two-hour buffer was ${latest.f.toFixed(1)} °F, ${Math.round((now-latest.t)/60000)} minutes before cutoff.${trend} These reports describe the preceding day only. Exact publication times are unavailable.`;
}

function newerMaxes(plan, global, regional) {
  const run = Date.parse(plan.run+'Z') + 6*HOUR;
  const series = {};
  for (const id of [...GLOBAL, REGIONAL]) {
    const source = id === REGIONAL ? regional : global;
    const key = id === REGIONAL ? 'temperature_2m' : 'temperature_2m_' + id;
    const h = source?.hourly;
    if (!Array.isArray(h?.time) || h.time[0] !== minute(run) || plan.now - run < 10*HOUR ||
        source.utc_offset_seconds !== 0 || source.hourly_units?.[key] !== '°F') continue;
    const points = Array.from({length:24}, (_, i) => {
      const t = plan.day.start + i*HOUR;
      return { t, f: h[key]?.[h.time.indexOf(minute(t))] };
    });
    if (points.every(p => Number.isFinite(p.f))) series[id] = points;
  }
  return modelMaxes(series, plan.day.start, plan.day.end, plan.city, undefined);
}

const rawMax = m => m.max - m.bias;
const ans = b => b ? 'yes' : 'no';
const diff = n => (n >= 0 ? '+' : '') + n.toFixed(2);

// Compare identical global model sets. A regional model adds further
// context to the range only and cannot change the blend or original price.
export function sensitivity(original, newer, dist) {
  const all = [...original, ...newer].map(rawMax);
  const lo = Math.min(...all), hi = Math.max(...all), span = hi-lo;
  const global = newer.filter(m => GLOBAL.includes(m.id));
  const comparison = GLOBAL.every(id => global.some(m => m.id === id)) ? blendForecast(global,24) : null;
  const delta = comparison ? comparison.mu - dist.mu : null;
  return {
    lo, hi, span, wide: span > 2*dist.sigma,
    mean: comparison?.mu ?? null, delta, moved: delta === null ? null : Math.abs(delta) >= dist.sigma,
  };
}

function bracketEvidence({strike_type, floor_strike:floor, cap_strike:cap}, mu) {
  const lower = strike_type === 'less' ? -Infinity : floor + (strike_type === 'greater' ? 0.5 : -0.5);
  const upper = strike_type === 'greater' ? Infinity : cap + (strike_type === 'less' ? -0.5 : 0.5);
  const inside = x => x >= lower && x < upper;
  const edges = [lower,upper].filter(Number.isFinite);
  const margin = Math.min(...edges.map(x => Math.abs(x-mu)));
  return `Whole-degree rounding gives YES boundary values of ${edges.join(' and ')} °F. Baseline mean is ${margin.toFixed(2)} °F from the nearest boundary. Illustrative bracket membership at mean minus 1 °F, mean, mean plus 1 °F is ${[-1,0,1].map(v => inside(mu+v)?'inside':'outside').join(', ')}. This checks rounding only, before any settlement-source shift.`;
}

export function supplementalEvidence(plan, model, contract, [global, regional, csv]) {
  const newer = newerMaxes(plan, global, regional);
  const age = (plan.now-Date.parse(plan.run+'Z'))/HOUR-6;
  const {lo,hi,span,wide,mean,delta,moved} = sensitivity(model.models, newer, model.dist);
  const amended = [...GLOBAL,REGIONAL].map(id => {
    const m = newer.find(x => x.id === id);
    return MODEL_LABELS[id] + ' ' + (m ? rawMax(m).toFixed(1) : 'unavailable');
  }).join(', ');
  return [
    'The baseline uses the three 12 UTC models only. All target-day observations are in the future at this cutoff. Later forecasts and prior-day observations are cross-checks only.',
    `Archived 18 UTC runs initialized ${age} hours before cutoff. Open-Meteo documents typical delays of 4–6 hours globally and 1–3 hours regionally. Exact historical release times are unavailable. Raw hourly maxima over the same 24 hours (°F) were ${amended}.`,
    delta === null ? 'A complete newer three-model comparison is unavailable. No substitution was made.'
      : `Using the identical three global models and peak adjustment, the 18 UTC mean is ${mean.toFixed(2)} °F. Change ${diff(delta)} °F. Absolute change at least one baseline standard deviation (${model.dist.sigma.toFixed(2)} °F)? ${ans(moved)}.`,
    `Across both runs, all available raw maxima span ${lo.toFixed(1)} to ${hi.toFixed(1)} °F, a range of ${span.toFixed(1)} °F. Range greater than two baseline standard deviations (${(2*model.dist.sigma).toFixed(2)} °F)? ${ans(wide)}.`,
    bracketEvidence(contract, model.dist.mu),
    stationEvidence(plan,csv),
  ];
}
