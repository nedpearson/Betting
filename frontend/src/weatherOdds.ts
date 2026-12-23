// Information-only probability model for Kalshi daily high-temperature markets.
// Pure functions: no network, no credentials, no order routing. Output is an
// uncertified estimate shown next to the exchange price; it never feeds orders.

export type City = {
  key: string; name: string; station: string; series: string;
  lat: number; lon: number; lstOffset: number; grid?: string;
};

// lstOffset = hours from UTC in local STANDARD time. Model climate days run
// midnight to midnight standard time. Settlement figures come from exchange rules.
export const CITIES: Record<string, City> = {
  nyc: { key: 'nyc', name: 'New York (Central Park)', station: 'KNYC', series: 'KXHIGHNY', lat: 40.7789, lon: -73.9692, lstOffset: -5, grid: 'OKX/34,45' },
  chi: { key: 'chi', name: 'Chicago (Midway)', station: 'KMDW', series: 'KXHIGHCHI', lat: 41.7861, lon: -87.7522, lstOffset: -6, grid: 'LOT/72,69' },
  mia: { key: 'mia', name: 'Miami', station: 'KMIA', series: 'KXHIGHMIA', lat: 25.7881, lon: -80.3169, lstOffset: -5, grid: 'MFL/105,51' },
  lax: { key: 'lax', name: 'Los Angeles (LAX)', station: 'KLAX', series: 'KXHIGHLAX', lat: 33.9381, lon: -118.3889, lstOffset: -8, grid: 'LOX/149,41' },
  den: { key: 'den', name: 'Denver', station: 'KDEN', series: 'KXHIGHDEN', lat: 39.8467, lon: -104.6562, lstOffset: -7 },
  aus: { key: 'aus', name: 'Austin (Bergstrom)', station: 'KAUS', series: 'KXHIGHAUS', lat: 30.1831, lon: -97.6799, lstOffset: -6 },
};

export function cityForTicker(ticker: unknown): City | null {
  if (typeof ticker !== 'string') return null;
  const series = ticker.split('-')[0];
  return Object.values(CITIES).find(c => c.series === series) ?? null;
}

const MONTHS: Record<string, number> = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };

/** KXHIGHMIA-26DEC16[-T67] -> climate-day window in UTC ms for that city. */
export function climateDay(ticker: string, city: City): { date: string; start: number; end: number } | null {
  const m = /^[A-Z]+-(\d\d)([A-Z]{3})(\d\d)/.exec(ticker);
  if (!m || !(m[2] in MONTHS)) return null;
  const y = 2000 + Number(m[1]), mo = MONTHS[m[2]], d = Number(m[3]);
  const start = Date.UTC(y, mo, d) - city.lstOffset * 3600000;
  return { date: `${y}-${String(mo + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`, start, end: start + 86400000 };
}

export const minuteCities = ['nyc', 'chi', 'mia', 'lax'] as const;
const month = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
export function localDay(city: City, now: number) {
  // Climate day is fixed local standard time, including after UTC midnight.
  const d = new Date(now + city.lstOffset * 3600000);
  const event = city.series + '-' + d.toISOString().slice(2, 4) + month[d.getUTCMonth()].toUpperCase() + d.toISOString().slice(8, 10);
  return { city, event, day: climateDay(event, city)!,
    dateLabel: month[d.getUTCMonth()] + ' ' + d.getUTCDate() + ', ' + d.getUTCFullYear() };
}

// ---------- math ----------
export function normCdf(z: number): number {
  // Abramowitz-Stegun 7.1.26 via erf; error < 1.5e-7
  const x = Math.abs(z) / Math.SQRT2, t = 1 / (1 + 0.3275911 * x);
  const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return z >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
}

export type HighDist = {
  /** Running observed max so far (true value lies in [obsLo, obsHi]); null if the day has not started. */
  obsLo: number | null; obsHi: number | null;
  /** Max of the rest of the climate day ~ Normal(mu, sigma); mu null if the day is over. */
  mu: number | null; sigma: number;
};

/** P(final high < x) where final high = max(observed so far, rest of day). */
export function highCdf(x: number, d: HighDist): number {
  let pObs = 1;
  if (d.obsLo !== null && d.obsHi !== null) {
    if (d.obsHi - d.obsLo < 1e-6) pObs = x > d.obsLo ? 1 : 0;
    else pObs = Math.min(1, Math.max(0, (x - d.obsLo) / (d.obsHi - d.obsLo)));
  }
  const pFut = d.mu === null ? 1 : normCdf((x - d.mu) / Math.max(0.05, d.sigma));
  return pObs * pFut;
}

export type Strike = { strike_type: string | null; floor_strike: number | null; cap_strike: number | null };

/** Kalshi settles on The Weather Company's figure, which can differ from the NWS
 *  station reading by a degree. Keep that share of probability on each neighbour. */
export const SETTLE_SHIFT_P = 0.05;
function settleCdf(x: number, d: HighDist): number {
  // settled = true high + shift, shift in {-1, 0, +1} °F
  return (1 - 2 * SETTLE_SHIFT_P) * highCdf(x, d) + SETTLE_SHIFT_P * (highCdf(x - 1, d) + highCdf(x + 1, d));
}

/** Probability the contract settles YES. Settlement value is a whole °F. */
export function yesProbability(s: Strike, d: HighDist): number | null {
  return strikeProbability(s, d, settleCdf);
}

function strikeProbability(s: Strike, d: HighDist, highCdf: (x: number, d: HighDist) => number): number | null {
  const t = (s.strike_type || '').toLowerCase();
  let p: number;
  if (t === 'less' && s.cap_strike !== null) p = highCdf(s.cap_strike - 0.5, d);
  else if (t === 'less_or_equal' && s.cap_strike !== null) p = highCdf(s.cap_strike + 0.5, d);
  else if (t === 'greater' && s.floor_strike !== null) p = 1 - highCdf(s.floor_strike + 0.5, d);
  else if (t === 'greater_or_equal' && s.floor_strike !== null) p = 1 - highCdf(s.floor_strike - 0.5, d);
  else if (t === 'between' && s.floor_strike !== null && s.cap_strike !== null) p = highCdf(s.cap_strike + 0.5, d) - highCdf(s.floor_strike - 0.5, d);
  else return null;
  return Math.min(1, Math.max(0, p));
}

/** Kalshi taker fee per contract (dollars): 0.07 * P * (1-P). */
export const takerFee = (price: number) => 0.07 * price * (1 - price);

export function edges(pYes: number, yesAsk: number | null, noAsk: number | null) {
  const side = (p: number, ask: number | null) => ask === null || ask <= 0 || ask >= 1 ? null : {
    ask, edge: p - ask, edgeAfterFee: p - ask - takerFee(ask), roi: (p - ask - takerFee(ask)) / ask,
  };
  return { yes: side(pYes, yesAsk), no: side(1 - pYes, noAsk) };
}

// ---------- evidence parsing ----------
export type Obs = { time: number; lo: number; hi: number; f: number; source: string };

const c2f = (c: number) => c * 9 / 5 + 32;
const HOUR_MS = 3600000;
const sourceTime = (value: unknown) => typeof value === 'string' && /(Z|[+-]\d\d:\d\d)$/.test(value)
  ? Date.parse(value) : NaN;

/** NWS /stations/X/observations features -> observations with precision bounds in °F. */
export function parseNwsObservations(json: any, start: number, end: number, now: number): Obs[] {
  const out: Obs[] = [];
  for (const f of Array.isArray(json?.features) ? json.features : []) {
    const p = f?.properties, t = sourceTime(p?.timestamp), c = p?.temperature?.value;
    if (!Number.isFinite(t) || t < start || t >= end || t > now) continue;
    if (typeof c !== 'number' || !Number.isFinite(c) || p?.temperature?.unitCode !== 'wmoUnit:degC') continue;
    if (p.temperature.qualityControl && !['V', 'S', 'C', 'Z'].includes(p.temperature.qualityControl)) continue;
    // 5-minute ASOS reports whole °C (±0.5 °C); hourly METAR T-group has tenths.
    const whole = Math.abs(c - Math.round(c)) < 1e-6;
    const half = whole ? 0.5 : 0.05;
    out.push({ time: t, f: c2f(c), lo: c2f(c - half), hi: c2f(c + half), source: 'NWS ' + (whole ? '5-min' : 'hourly') });
    // 6-hour max group, when present, is a direct max with tenths precision.
    const mx = p?.maxTemperatureLast24Hours?.value;
    if (typeof mx === 'number' && Number.isFinite(mx) && t - 24 * 3600000 >= start) out.push({ time: t, f: c2f(mx), lo: c2f(mx - 0.05), hi: c2f(mx + 0.05), source: 'NWS 24h max' });
  }
  return out;
}

export type MinuteTempSnapshot = {
  observation?: { time?: string; temperature_f?: number; min_f?: number; max_f?: number; day?: string; high_f?: number; low_f?: number };
  scores?: { model: string; days: number; high_mae: number; high_bias: number }[];
  reports?: { type: string; date: string; issued?: string; max_f: number | null; min_f: number | null }[];
};

/** Extra room above a whole-°C 5-minute reading: a short peak can fall between samples,
 *  and Kalshi now settles on The Weather Company's figure, which can read a degree higher. */
export const UNSEEN_PEAK_F = 0.9;

/** Running observed high so far: [lo, hi] bounds for the true max, plus what set it. */
export function runningHigh(obs: Obs[], mt: MinuteTempSnapshot | null, date: string) {
  // Intraday CLI / DSM reports are whole °F and settlement-grade up to their issue time.
  let report: number | null = null, reportAt = -Infinity;
  for (const r of mt?.reports ?? []) {
    if (r.date === date && (r.type === 'cli' || r.type === 'dsm') && typeof r.max_f === 'number' && Number.isFinite(r.max_f) && (report === null || r.max_f >= report)) {
      report = r.max_f; const t = Date.parse(r.issued ?? ''); reportAt = Number.isFinite(t) ? Math.max(reportAt, t) : reportAt;
    }
  }
  const coarse = (o: Obs) => o.hi - o.lo > 1;
  let lo = -Infinity, hi = -Infinity, best: Obs | null = null;
  const sources: string[] = [];
  for (const o of obs) {
    if (o.lo > lo) lo = o.lo;
    if (o.time <= reportAt) continue; // the report already accounts for earlier readings
    const top = o.hi + (coarse(o) ? UNSEEN_PEAK_F : 0);
    if (top > hi) { hi = top; best = o; }
  }
  if (obs.length) sources.push(`NWS observations (${obs.length})`);
  const mo = mt?.observation;
  if (mo && mo.day === date && typeof mo.high_f === 'number' && Number.isFinite(mo.high_f)) {
    const c = (mo.high_f - 32) * 5 / 9, whole = Math.abs(c - Math.round(c)) < 0.02;
    const half = whole ? 0.9 : 0.1;
    lo = Math.max(lo, mo.high_f - half);
    // A climate-day high that rounds to the report (or below) is the reading the report
    // already counted; one that rounds higher is newer evidence and keeps its full range.
    if (report === null || Math.round(mo.high_f) > report) hi = Math.max(hi, mo.high_f + half + (whole ? UNSEEN_PEAK_F : 0));
    sources.push('minuteTemp climate-day high');
  }
  if (mo && mo.day === date && typeof mo.temperature_f === 'number' && Number.isFinite(mo.temperature_f) && !(Date.parse(mo.time ?? '') <= reportAt)) {
    // These fields describe the precision of this reading. Only trust a paired
    // interval containing the reading within the whole-°C rounding bounds.
    const { min_f, max_f, temperature_f } = mo;
    const valid = typeof min_f === 'number' && typeof max_f === 'number' &&
      min_f <= temperature_f && temperature_f <= max_f &&
      temperature_f - min_f <= 0.9 + 1e-6 && max_f - temperature_f <= 0.9 + 1e-6;
    const lo2 = valid ? min_f : temperature_f - 0.9;
    const hi2 = valid ? max_f : temperature_f + 0.9;
    lo = Math.max(lo, lo2); hi = Math.max(hi, hi2 + (hi2 - lo2 > 1 ? UNSEEN_PEAK_F : 0));
  }
  if (report !== null) { lo = Math.max(lo, report - 0.5); hi = Math.max(hi, report + 0.49); sources.push('NWS CLI/DSM so far'); }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return null;
  if (hi < lo) hi = lo;
  return { lo, hi, point: best ? best.f : (lo + hi) / 2, report, sources };
}

export type ModelMax = { id: string; label: string; max: number; mae: number; bias: number; biasSource: 'measured' | 'default' };

// Open-Meteo model id -> minuteTemp score label (30-day day-ahead high error at this station).
export const MODEL_LABELS: Record<string, string> = {
  nws: 'NWS Gridpoint Forecast', ncep_nbm_conus: 'NBM CONUS', gfs_global: 'GFS Global', gfs_seamless: 'GFS Seamless',
  ncep_hrrr_conus: 'HRRR CONUS', ecmwf_ifs025: 'ECMWF IFS 0.25', ecmwf_aifs025_single: 'ECMWF AIFS 0.25', icon_global: 'DWD ICON',
  gem_global: 'GEM GDPS 0.125', jma_gsm: 'JMA GSM 0.5', ukmo_global_deterministic_10km: 'UKMO Global 10km', meteofrance_arpege_world: 'ARPEGE World',
};
export const OPEN_METEO_MODELS = Object.keys(MODEL_LABELS).filter(k => k !== 'nws');

/** Max of an hourly series inside [from, to). */
function windowMax(points: { t: number; f: number }[], from: number, to: number): number | null {
  let m = -Infinity;
  for (const p of points) if (p.t >= from && p.t < to && Number.isFinite(p.f)) m = Math.max(m, p.f);
  return Number.isFinite(m) ? m : null;
}

export function nwsHourlyPoints(json: any): { t: number; f: number }[] {
  const ps = json?.properties?.periods;
  if (!Array.isArray(ps)) return [];
  return ps.filter((p: any) => p?.temperatureUnit === 'F' && Number.isFinite(p.temperature))
    .map((p: any) => ({ t: sourceTime(p.startTime), f: p.temperature })).filter((p: any) => Number.isFinite(p.t));
}

export function openMeteoPoints(json: any): Record<string, { t: number; f: number }[]> {
  const h = json?.hourly, out: Record<string, { t: number; f: number }[]> = {};
  // The request asks for GMT and Fahrenheit. Never reinterpret a response that
  // declares different units or a local time offset as those requested units.
  if (!h || !Array.isArray(h.time) || json.utc_offset_seconds !== 0) return out;
  const times = h.time.map((s: unknown) => typeof s === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d)?Z?$/.test(s)
    ? Date.parse(s.endsWith('Z') ? s : s + 'Z') : NaN);
  for (const id of OPEN_METEO_MODELS) {
    const arr = h['temperature_2m_' + id];
    if (!Array.isArray(arr) || json.hourly_units?.['temperature_2m_' + id] !== '°F') continue;
    out[id] = times.map((t: number, i: number) => ({ t, f: arr[i] })).filter((p: any) => Number.isFinite(p.t) && Number.isFinite(p.f));
  }
  return out;
}

/** Upcoming full hours must all be present. A fresh intraday forecast need not
 * contain hours that have already elapsed; a day-ahead forecast needs all 24. */
export function hourlyCoverage(points: { t: number; f: number }[], from: number, to: number) {
  // In the final partial hour the current hour is the only remaining forecast.
  const next = Math.ceil(from / HOUR_MS) * HOUR_MS;
  const first = next >= to && from < to ? Math.floor(from / HOUR_MS) * HOUR_MS : next;
  const expected = Math.max(0, Math.ceil((to - first) / HOUR_MS));
  const slots = new Map<number, number>();
  const inputSlots = new Map<number, number>();
  let conflict = false, invalidHour = false;
  const inputFrom = Math.floor(from / HOUR_MS) * HOUR_MS;
  for (const p of points) {
    if (!Number.isFinite(p.t) || !Number.isFinite(p.f) || p.t < inputFrom || p.t >= to) continue;
    // modelMaxes may also use the current partial-hour slot. Validate every
    // input that can reach its maximum, not just the required future slots.
    if (p.t % HOUR_MS !== 0) { invalidHour = true; continue; }
    if (inputSlots.has(p.t) && inputSlots.get(p.t) !== p.f) conflict = true;
    inputSlots.set(p.t, p.f);
    if (p.t >= first) slots.set(p.t, p.f);
  }
  return { expected_hours: expected, observed_hours: slots.size, complete: expected > 0 && slots.size === expected && !conflict && !invalidHour,
    from: new Date(first).toISOString(), to: new Date(to).toISOString(), conflicting_duplicate: conflict, invalid_hour: invalidHour };
}

/**
 * Each model's max over the rest of the climate day, bias-corrected with the station's
 * measured day-ahead error when minuteTemp supplies it. Hourly samples miss the peak
 * between hours, so models without a measured bias get +0.8 °F when the window covers
 * the afternoon peak.
 */
export function modelMaxes(series: Record<string, { t: number; f: number }[]>, from: number, to: number, city: City, scores: MinuteTempSnapshot['scores']): ModelMax[] {
  const local = (t: number) => ((new Date(t + city.lstOffset * 3600000).getUTCHours()) + 24) % 24;
  let coversPeak = false;
  for (let t = from; t < to; t += 3600000) { const h = local(t); if (h >= 11 && h <= 17) { coversPeak = true; break; } }
  const out: ModelMax[] = [];
  for (const [id, pts] of Object.entries(series)) {
    const max = windowMax(pts, from, to);
    if (max === null) continue;
    const label = MODEL_LABELS[id] ?? id;
    // As in the four-city scan, a station needs one valid score per model.
    // The absolute mean error cannot exceed the mean absolute error.
    const matches = Array.isArray(scores) ? scores.filter(x => x?.model === label) : [];
    const row = matches.length === 1 ? matches[0] : null;
    const s = row && Number.isSafeInteger(row.days) && row.days >= 10 && row.days <= 30 &&
      Number.isFinite(row.high_mae) && row.high_mae >= 0 && Number.isFinite(row.high_bias) &&
      Math.abs(row.high_bias) <= row.high_mae + 1e-6 ? row : null;
    const bias = s && coversPeak ? -s.high_bias : coversPeak ? 0.8 : 0.3;
    out.push({ id, label, max: max + bias, mae: s ? Math.max(0.8, s.high_mae) : 2.2, bias, biasSource: s && coversPeak ? 'measured' : 'default' });
  }
  return out;
}

/** Combine models: inverse-MAE² weighted mean; sigma from skill, spread and time left. */
export function blendForecast(models: ModelMax[], hoursLeft: number) {
  if (!models.length) return null;
  let wsum = 0, mu = 0, maeW = 0;
  for (const m of models) { const w = 1 / (m.mae * m.mae); wsum += w; mu += w * m.max; maeW += w * m.mae; }
  mu /= wsum; maeW /= wsum;
  let v = 0; for (const m of models) v += (1 / (m.mae * m.mae)) * (m.max - mu) ** 2; v /= wsum;
  const spread = Math.sqrt(v);
  // Normal sigma ≈ 1.25 × MAE for a full day ahead; less uncertainty as the day runs out.
  const lead = Math.min(1, 0.3 + Math.max(0, hoursLeft) / 16);
  const sigma = Math.max(0.6, Math.sqrt((1.25 * maeW * lead) ** 2 + (0.6 * spread) ** 2));
  return { mu, sigma, spread, models: models.length, mae: maeW };
}

export type OddsInput = {
  ticker: string; now: number;
  nwsObservations?: any; nwsHourly?: any; openMeteo?: any; minuteTemp?: MinuteTempSnapshot | null;
};

/** Distribution of the final daily high for the event of `ticker`. */
export function highDistribution(inp: OddsInput) {
  const city = cityForTicker(inp.ticker);
  if (!city) return null;
  const day = climateDay(inp.ticker, city);
  if (!day) return null;
  const { now } = inp;
  if (!Number.isFinite(now)) return null;
  const started = now >= day.start, over = now >= day.end;
  const nwsObs = started ? parseNwsObservations(inp.nwsObservations, day.start, day.end, now) : [];
  // minuteTemp is the primary source: when it has today's high for this station, the NWS
  // readings are only a fallback and are not mixed in.
  const mo = inp.minuteTemp?.observation;
  // Current reading: minuteTemp first (Central Park only reports about hourly, other stations
  // every few minutes); NWS only when minuteTemp has nothing recent.
  const mtTtl = (city.key === 'nyc' ? 90 : 20) * 60000;
  const mt = mo && Number.isFinite(mo.temperature_f) ? sourceTime(mo.time) : NaN;
  const mtFresh = Number.isFinite(mt) && mt <= now && now - mt <= mtTtl;
  // A stalled minuteTemp feed must not hide newer NWS readings of a higher temperature.
  const mtForDay = mtFresh && mt >= day.start && mt < day.end && mo?.day === day.date;
  const mtHasHigh = mtForDay && !!mo && typeof mo.high_f === 'number' && Number.isFinite(mo.high_f);
  const obs = mtHasHigh ? [] : nwsObs;
  // A future/misdated/stalled current snapshot must not add a temperature or
  // daily high to today's maximum. Historical NWS observations remain valid
  // evidence of a previously observed high. Reports need an actual issue time.
  const verifiedMinuteTemp = inp.minuteTemp ? { ...inp.minuteTemp, observation: mtForDay ? mo : undefined,
    reports: (inp.minuteTemp.reports ?? []).filter(r => r.date === day.date &&
      Number.isFinite(sourceTime(r.issued)) && sourceTime(r.issued) <= now),
  } : null;
  const running = started ? runningHigh(obs, verifiedMinuteTemp, day.date) : null;
  const readings: 'minuteTemp' | 'NWS' | null = !started ? null : mtHasHigh ? 'minuteTemp' : nwsObs.length || running ? 'NWS' : null;
  const from = Math.max(now, day.start), hoursLeft = Math.max(0, (day.end - from) / 3600000);
  const series: Record<string, { t: number; f: number }[]> = { ...openMeteoPoints(inp.openMeteo) };
  const nwsUpdated = sourceTime(inp.nwsHourly?.properties?.updateTime);
  const nwsAge = Number.isFinite(nwsUpdated) ? now - nwsUpdated : null;
  // An explicitly future or more-than-one-day-old issuance is not a current
  // NWS forecast. Unknown issuance is exposed below, never marked verified.
  const nws = nwsAge !== null && (nwsAge < 0 || nwsAge > 24 * HOUR_MS) ? [] : nwsHourlyPoints(inp.nwsHourly);
  if (nws.length) series.nws = nws;
  const coverage = Object.entries(series).map(([id, points]) => ({ id, ...hourlyCoverage(points, from, day.end) }));
  const complete = Object.fromEntries(Object.entries(series).filter(([id]) => coverage.find(c => c.id === id)?.complete));
  // Include the current partial hour: hourly values describe that hour, while
  // coverage above only requires full upcoming hours until the final hour.
  const models = over ? [] : modelMaxes(complete, Math.max(day.start, Math.floor(from / HOUR_MS) * HOUR_MS), day.end, city, inp.minuteTemp?.scores);
  const blend = over ? null : blendForecast(models, hoursLeft);
  const nwsLatest = nwsObs.length ? nwsObs.reduce((a, b) => (b.time > a.time ? b : a)) : null;
  let latest: { time: number; f: number; source: string } | null = null;
  if (mtFresh) latest = { time: mt, f: mo!.temperature_f!, source: 'minuteTemp' };
  else if (nwsLatest && now - nwsLatest.time <= mtTtl) latest = { time: nwsLatest.time, f: nwsLatest.f, source: 'NWS' };
  const dist: HighDist = {
    obsLo: running?.lo ?? null, obsHi: running?.hi ?? null,
    mu: blend ? blend.mu : null, sigma: blend ? blend.sigma : 1,
  };
  const warnings: string[] = [];
  if (coverage.some(c => !c.complete)) warnings.push('Incomplete hourly forecast models were excluded from the daily-high estimate.');
  if (inp.nwsHourly && nwsAge === null) warnings.push('NWS forecast issue time is unavailable.');
  if (inp.nwsHourly && nwsAge !== null && (nwsAge < 0 || nwsAge > 24 * HOUR_MS)) warnings.push('NWS forecast has a future or stale issue time and was excluded.');
  if (inp.openMeteo) warnings.push('Open-Meteo live response does not identify each model run time; forecast vintage is unverified.');
  if (started && !latest) warnings.push('No recent station observation is available.');
  if (started && !running) warnings.push('No station observations for today yet; using forecasts only.');
  if (!over && !blend) warnings.push('No forecast data for the rest of the day.');
  // Missing data must never read as certainty: an active day needs a rest-of-day
  // forecast, and a finished day needs observations.
  if (!over && !blend) return null;
  if (over && !running) return null;
  return {
    city, day, hoursLeft, over, dist, running, blend, models,
    current: latest ? { f: latest.f, time: new Date(latest.time).toISOString(), source: latest.source } : null,
    minutetemp: !!inp.minuteTemp,
    forecast_inputs: { coverage,
      nws_updated_at: Number.isFinite(nwsUpdated) ? new Date(nwsUpdated).toISOString() : null,
      nws_age_seconds: nwsAge === null ? null : nwsAge / 1000,
      open_meteo_run_time: null,
      open_meteo_vintage_status: inp.openMeteo ? 'unverified' : 'unavailable',
    },
    readings,
    warnings,
  };
}

export type ContractRow = Strike & { ticker: string; yes_sub_title?: string | null; title?: string | null; yes_ask: string | null; no_ask: string | null; yes_bid: string | null; no_bid: string | null };

const num = (x: string | null | undefined) => { const n = typeof x === 'string' ? Number(x) : NaN; return Number.isFinite(n) ? n : null; };

/** True once the climate day is past 5 PM local standard time: the high is then mostly
 *  set by readings the market can see before we do. */
export function peakPassed(day: { start: number; end: number }, now: number) {
  return now >= day.start + 17 * 3600000;
}

export function weatherConflict(p: number | null, market: number | null, opts: { peakPassed?: boolean; dayAhead?: boolean }) {
  // When the market contradicts the model by 25+ points and it is nearly settled, the
  // day's peak has passed, or the day hasn't started (a forecast a day out can be a few
  // degrees off), or by 40+ points at any time, it most likely reflects a reading
  // the model has not seen; never flag that as an edge.
  if (p === null || market === null) return false;
  // Include exact decimal boundaries despite binary floating-point subtraction.
  const gapAbs = Math.abs(p - market) + 1e-10;
  return gapAbs >= 0.4 || (gapAbs >= 0.25 && (market >= 0.9-1e-10 || market <= 0.1+1e-10 || opts.peakPassed === true || opts.dayAhead === true));
}

/** Identical edge filters for the legacy model and alternative research inputs. */
export function priceWeatherContract(c: ContractRow, p: number | null, opts: { peakPassed?: boolean; dayAhead?: boolean } = {}) {
  if (p !== null && (!Number.isFinite(p) || p < 0 || p > 1)) p = null;
  const e = p === null ? null : edges(p, num(c.yes_ask), num(c.no_ask));
  const yb = num(c.yes_bid), ya = num(c.yes_ask);
  const market = yb !== null && ya !== null && ya >= yb ? (yb + ya) / 2 : ya ?? null;
  let pick: 'YES' | 'NO' | null = null;
  const conflict = weatherConflict(p, market, opts);
  if (e && !conflict) {
    const y = e.yes?.edgeAfterFee ?? -1, n = e.no?.edgeAfterFee ?? -1;
    if (Math.max(y, n) >= 0.03) pick = y >= n ? 'YES' : 'NO';
    // Never bet against a market that is 90%+ sure: the model's small tail
    // (rounding, settlement source) is not information the market lacks.
    if (market !== null && ((market >= 0.9 && pick === 'NO') || (market <= 0.1 && pick === 'YES'))) pick = null;
  }
  return { ticker: c.ticker, label: c.yes_sub_title || c.title || c.ticker, strike_type: c.strike_type, floor_strike: c.floor_strike, cap_strike: c.cap_strike,
    model_yes: p, market_yes: market, gap: p !== null && market !== null ? p - market : null, yes_ask: ya, no_ask: num(c.no_ask), yes_bid: yb, no_bid: num(c.no_bid), edge: e, pick, conflict };
}

export function priceContracts(contracts: ContractRow[], dist: HighDist, opts: { peakPassed?: boolean; dayAhead?: boolean } = {}) {
  return contracts.map(c => priceWeatherContract(c, yesProbability(c, dist), opts))
    .sort((a, b) => (a.floor_strike ?? a.cap_strike ?? 0) - (b.floor_strike ?? b.cap_strike ?? 0) || (a.cap_strike ?? 999) - (b.cap_strike ?? 999));
}

// The day-ahead study uses unadjusted whole-day maxima from a single vintage.
// Residuals are against final exchange values and already include both station
// offsets and the gap between hourly and true daily maxima.
export const WEATHER_CALIBRATION_MODELS = ['gfs_global', 'ecmwf_ifs025', 'icon_global'] as const;
export type WeatherCalibration = {
  cutoff: string;
  lastSettlement: string;
  cycleUTC: number;
  priorDays: number;
  spreadSlope: number;
  cities: Record<string, { n: number; bias: number; variance: number; meanSpread2: number }>;
};

export function weatherPredictors(models: ModelMax[]) {
  const highs: number[] = [];
  for (const id of WEATHER_CALIBRATION_MODELS) {
    const matches = models.filter(m => m.id === id);
    if (matches.length !== 1) return null;
    const { max, bias } = matches[0];
    if (!Number.isFinite(max) || !Number.isFinite(bias)) return null;
    highs.push(max - bias);
  }
  const mean = highs.reduce((sum, v) => sum + v, 0) / highs.length;
  const spread2 = highs.reduce((sum, v) => sum + (v - mean) ** 2, 0) / highs.length;
  return { mean, spread2 };
}

/** For complete day-ahead runs only. Caller checks forecast vintage and cutoff. */
export function calibratedWeatherDist(models: ModelMax[], cityKey: string, fit: WeatherCalibration): HighDist | null {
  const city = fit.cities[cityKey];
  const inputs = weatherPredictors(models);
  if (!inputs || !city || !(city.n > 0) || !(fit.priorDays > 0) || !(city.variance > 0) ||
    !(fit.spreadSlope >= 0 && fit.spreadSlope <= 1) || !(city.meanSpread2 >= 0)) return null;
  // Spread is centered on the training average so ordinary disagreement isn't
  // counted twice. Include location-estimation uncertainty and a 1 °F floor.
  const variance = city.variance * (1 + 1 / (city.n + fit.priorDays)) +
    fit.spreadSlope * (inputs.spread2 - city.meanSpread2);
  const mu = inputs.mean + city.bias;
  if (!Number.isFinite(variance) || !Number.isFinite(mu)) return null;
  return { mu, sigma: Math.sqrt(Math.max(1, variance)), obsLo: null, obsHi: null };
}

/** One whole-degree continuity correction. No second station-shift kernel. */
export function weatherRawProbability(strike: Strike, dist: HighDist | null): number | null {
  if (!dist || dist.mu === null || !Number.isFinite(dist.mu) || !Number.isFinite(dist.sigma) ||
    dist.sigma <= 0 || dist.obsLo !== null || dist.obsHi !== null) return null;
  const p = strikeProbability(strike, dist, highCdf);
  return Number.isFinite(p) ? p : null;
}
