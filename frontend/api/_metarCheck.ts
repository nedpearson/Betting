// Hourly METARs corroborate the sampled high only. A peak between reports
// may be missing. Never substitute this for a climate report or settlement.
import { CITIES, type City } from '../src/weatherOdds.js';

const ttl = 90 * 60_000;
type Sample = { station: string; latest: number; high: number; count: number };

// Validate station, observation clock and temperature against the raw report.
// The remarks T-group has tenths of °C, while the body has whole °C.
function matchesReport(row: any, time: number) {
  const raw = row.rawOb;
  const stamp = new Date(time).toISOString().slice(8, 16).replace(/[:T]/g, '') + 'Z';
  if (typeof raw !== 'string' || !['METAR', 'SPECI'].includes(row.metarType) ||
      !raw.startsWith(row.metarType + ' ' + row.icaoId + ' ' + stamp + ' ')) return false;
  const [body, remarks] = raw.split(' RMK ');
  const tenths = remarks?.match(/\bT([01])(\d{3})(?:[01]\d{3})?\b/);
  if (tenths) return row.temp === (tenths[1] === '1' ? -1 : 1) * Number(tenths[2]) / 10;
  const whole = body.match(/\s(M?)(\d{2})\/(?:M?\d{2})?(?:\s|$)/);
  return !!whole && row.temp === (whole[1] ? -1 : 1) * Number(whole[2]);
}

export async function metarCheck(city: City, day: {start: number; end: number}, now: number): Promise<Sample | null> {
  try {
    const station = Object.hasOwn(CITIES, city.key) && CITIES[city.key].station;
    if (!station || station !== city.station || !(day.start <= now && now < day.end) ||
        day.end - day.start !== 86400000 || (day.start + CITIES[city.key].lstOffset * 3600000) % 86400000 !== 0) return null;
    const url = 'https://aviationweather.gov/api/data/metar?ids=' + station + '&format=json&hours=24';
    const res = await fetch(url, {credentials:'omit', redirect:'error', cache:'no-store', signal:AbortSignal.timeout(10000),
      headers:{Accept:'application/json', 'User-Agent':'Betting public research (https://github.com/nedpearson/Betting)'}});
    if (!res.ok) return null;
    const rows = await res.json();
    if (!Array.isArray(rows)) return null;
    const samples = new Map<number, number>();
    for (const row of rows) {
      if (row?.icaoId !== station || !Number.isSafeInteger(row.obsTime) || row.obsTime % 60 !== 0) return null;
      const time = row.obsTime * 1000;
      if (time < day.start) continue;
      // reportTime may round up to the next hour. receiptTime is availability.
      const received = typeof row.receiptTime === 'string' && row.receiptTime.endsWith('Z') ? Date.parse(row.receiptTime) : NaN;
      if (!(time <= received && received <= now) || !Number.isFinite(row.temp) || row.temp < -90 || row.temp > 60 ||
          !Number.isSafeInteger(row.qcField) || row.qcField < 0 || !matchesReport(row, time) || samples.has(time)) return null;
      samples.set(time, row.temp);
    }
    let latest = day.start, high = -Infinity;
    for (const [time, temp] of [...samples].sort(([a],[b]) => a - b)) {
      if (time - latest > ttl) return null;
      latest = time;
      high = Math.max(high, temp);
    }
    if (!samples.size || now - latest >= ttl) return null;
    return {station, latest, high:high * 9 / 5 + 32, count:samples.size};
  } catch { return null; }
}
