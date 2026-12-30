import { CITIES, MODEL_LABELS } from './weatherOdds.js';

const dayMs = 86400000;
const stationIds: Record<string, string> = {
  KNYC: 'USW00094728', KMDW: 'USW00014819', KMIA: 'USW00012839', KLAX: 'USW00023174',
};
const names: Record<string, string> = {
  ...MODEL_LABELS, nws_gridpoint: 'NWS Gridpoint Forecast', cma_grapes_global: 'CMA GRAPES 0.125',
  ecmwf_ifs: 'ECMWF IFS HRES 9km', gem_regional: 'GEM RDPS', ncep_aigfs025: 'NOAA AIGFS',
  ncep_hrrr_conus_15min: 'HRRR CONUS 15min', ncep_rrfs_conus: 'RRFS CONUS',
};
function instant(value: unknown) {
  return typeof value === 'string' && /(Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN;
}
function climateDate(city: string, time: number) {
  return new Date(time + CITIES[city].lstOffset * 3600000).toISOString().slice(0, 10);
}
function validSnapshot(snapshot: any, city: string, now: number) {
  const station = Object.hasOwn(CITIES, city) && CITIES[city].station;
  const time = instant(snapshot?.retrieved);
  return station && stationIds[station] && snapshot?.station === station && snapshot.state === 'personal_research'
    && Number.isFinite(now) && time <= now && now - time <= 10 * 60000 && climateDate(city, time) === climateDate(city, now);
}

// The bridge rolls the summary date at local standard midnight. A late report
// can still belong to yesterday. Export its time only, never a price input.
export function minuteRolloverAt(snapshot: any, city: string, now: number): string | null {
  if (!validSnapshot(snapshot, city, now)) return null;
  const obs = snapshot.observation;
  const time = instant(obs?.time);
  if (!Number.isFinite(obs?.temperature_f) || obs.day_mode !== 'nws_climate_day' ||
      (obs.station != null && obs.station !== snapshot.station) ||
      (obs.station_id != null && obs.station_id !== snapshot.station) ||
      !(time <= instant(snapshot.retrieved)) || now - time >= (city === 'nyc' ? 90 : 20) * 60000) return null;
  const today = climateDate(city, now), reported = climateDate(city, time);
  return reported !== today && (obs.day === today || obs.day === reported) ? obs.time : null;
}

function currentObservation(snapshot: any, city: string, now: number) {
  if (!validSnapshot(snapshot, city, now)) return null;
  const day = climateDate(city, now), obs = snapshot.observation;
  const observed = instant(obs?.time), fetched = instant(snapshot.retrieved);
  if (!obs || (obs.day != null && obs.day !== day) || (obs.day_mode && obs.day_mode !== 'nws_climate_day') ||
      (obs.station != null && obs.station !== snapshot.station) ||
      (obs.station_id != null && obs.station_id !== snapshot.station) ||
      !(observed <= fetched) || now - observed > (city === 'nyc' ? 90 : 20) * 60000 ||
      climateDate(city, observed) !== day) return null;
  return obs;
}

// Display only. The timestamp identifies the station day even when the provider
// has not supplied its daily summary. Never infer a high from a point reading.
export function minuteReading(snapshot: any, city: string, now: number) {
  const obs = currentObservation(snapshot, city, now);
  if (!Number.isFinite(obs?.temperature_f)) return null;
  return { day: climateDate(city, now), time: obs.time, temperature_f: obs.temperature_f };
}

export function displayTemperature(snapshot: any, live: any, city: string, now: number) {
  const rest = minuteReading(snapshot, city, now);
  const t = instant(live?.time);
  if (Object.hasOwn(CITIES, city) && CITIES[city].station === live?.station_id && Number.isFinite(live?.temperature_f) &&
      t <= now && now - t <= (city === 'nyc' ? 90 : 5) * 60000 &&
      climateDate(city, t) === climateDate(city, now) && (!rest || t >= instant(rest.time))) {
    return { source: 'Stream', time: live.time, temperature_f: live.temperature_f };
  }
  return rest && { source: 'REST', time: rest.time, temperature_f: rest.temperature_f };
}

// Compare the latest available same-day station report to the observed high.
// Rounding is a sensitivity check, never a settlement or a correction to the source.
export function minuteHighEvidence(snapshot: any, city: string, now: number) {
  const obs = currentObservation(snapshot, city, now);
  if (!obs?.day || !Number.isFinite(obs.high_f) ||
      (obs.temperature_f !== undefined && (!Number.isFinite(obs.temperature_f) || obs.temperature_f > obs.high_f))) return null;
  const day = obs.day, fetched = instant(snapshot.retrieved);
  const reports = (Array.isArray(snapshot.reports) ? snapshot.reports : [])
    .filter((r: any) => r?.date === day && ['cli', 'dsm'].includes(r.type));
  const wrongStation = reports.some((r: any) => r.station && r.station !== snapshot.station);
  const latest = reports.filter((r: any) => (!r.station || r.station === snapshot.station) && Number.isInteger(r.max_f) &&
    instant(r.issued) <= fetched && climateDate(city, instant(r.issued)) === day)
    .sort((a: any, b: any) => instant(b.issued) - instant(a.issued) || a.type.localeCompare(b.type))[0];
  const summary = { high: Number(obs.high_f), rounded: Math.round(obs.high_f),
    report: (latest?.max_f ?? null) as number | null, source: (latest?.type.toUpperCase() ?? null) as string | null };
  return { summary, latest, wrongStation };
}

export function minuteHighCheck(snapshot: any, city: string, now: number) {
  return minuteHighEvidence(snapshot, city, now)?.summary ?? null;
}

const count = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;
const isError = (n: unknown): n is number => Number.isFinite(n) && (n as number) >= 0;

// Provider aggregates need not cover the same dates as the matched NOAA subset.
// Join by explicit model identity, never row order, and never turn missing evidence into zero error.
export function minuteRanks(snapshot: any, audit: any, city: string, now: number) {
  if (!validSnapshot(snapshot, city, now) || audit?.station !== snapshot.station ||
      audit.status !== 'RETROSPECTIVE_NOT_CERTIFIED' || audit.noaa_station !== stationIds[audit.station] ||
      audit.end !== climateDate(city, now) || audit.start !== new Date(Date.parse(audit.end) - 29 * dayMs).toISOString().slice(0, 10) ||
      !count(audit.independent_observation_days) || audit.independent_observation_days > 30 || !Array.isArray(audit.models)) return null;
  const scores = Array.isArray(snapshot.scores) ? snapshot.scores : [];
  const rows = [];
  for (const m of audit.models) {
    if (typeof m?.model !== 'string' || !Object.hasOwn(names, m.model) ||
        !count(m.matched_days) || !m.matched_days || m.matched_days > audit.independent_observation_days ||
        !count(m.provider_days) || m.matched_days > m.provider_days || m.provider_days > 30 || !isError(m.mae_f)) continue;
    const label = names[m.model];
    if (audit.models.filter((r: any) => names[r?.model] === label).length !== 1) continue;
    const matches = scores.filter((s: any) => s?.model === label);
    const score = matches.length === 1 && matches[0];
    const provider = score && count(score.days) && score.days > 0 && score.days <= 30 && isError(score.high_mae)
      ? { days: score.days, mae: score.high_mae } : null;
    rows.push({ label, provider, days: m.matched_days, mae: m.mae_f, bias: Number.isFinite(m.bias_f) ? m.bias_f : null,
      conflicts: count(m.conflicting_rows) ? m.conflicting_rows : null, unmatched: m.provider_days - m.matched_days });
  }
  return rows.sort((a, b) => a.mae - b.mae || b.days - a.days || a.label.localeCompare(b.label));
}
