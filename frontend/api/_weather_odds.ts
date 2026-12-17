// Information-only odds for Kalshi daily-high weather markets. Read-only public data
// plus the private minuteTemp bridge; no Kalshi credentials, no order routing.
import { CITIES, OPEN_METEO_MODELS, cityForTicker, climateDay, highDistribution, priceContracts, type City } from '../src/weatherOdds.js';
import { normalizeContract } from './_terminal.js';
import { minuteTempSnapshot } from './_weatheredge.js';

const KALSHI = 'https://external-api.kalshi.com/trade-api/v2';
const UA = 'BridgeBox research (weather odds)';

async function getJson(url: string, ms = 8000) {
  const r = await fetch(url, { headers: { Accept: 'application/geo+json, application/json', 'User-Agent': UA }, cache: 'no-store', redirect: 'follow', signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw Error('HTTP ' + r.status);
  return r.json();
}

const cache = new Map<string, { at: number; data: any }>();
async function cached<T>(key: string, ttl: number, fn: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.data;
  const data = await fn();
  if (cache.size > 80) cache.delete(cache.keys().next().value!);
  cache.set(key, { at: Date.now(), data });
  return data;
}

async function hourlyUrl(city: City): Promise<string> {
  if (city.grid) return `https://api.weather.gov/gridpoints/${city.grid}/forecast/hourly`;
  return cached('points:' + city.key, 86400000, async () => {
    const p = await getJson(`https://api.weather.gov/points/${city.lat},${city.lon}`);
    const u = p?.properties?.forecastHourly;
    if (typeof u !== 'string' || !u.startsWith('https://api.weather.gov/')) throw Error('No hourly forecast');
    return u;
  });
}

function openMeteoUrl(city: City) {
  return 'https://api.open-meteo.com/v1/forecast?' + new URLSearchParams({
    latitude: String(city.lat), longitude: String(city.lon), hourly: 'temperature_2m', models: OPEN_METEO_MODELS.join(','),
    temperature_unit: 'fahrenheit', timezone: 'GMT', past_days: '1', forecast_days: '3',
  });
}

export async function weatherOdds(req: any, res: any) {
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  const ticker = req.query?.ticker;
  if (typeof ticker !== 'string' || !/^[A-Z0-9_.-]{1,128}$/.test(ticker)) return res.status(400).json({ error: 'Invalid ticker' });
  const city = cityForTicker(ticker);
  if (!city) return res.status(404).json({ error: 'No supported daily-high city for this market', supported: Object.values(CITIES).map(c => c.series) });
  const day = climateDay(ticker, city);
  if (!day) return res.status(400).json({ error: 'Could not read the market date' });
  const event = ticker.split('-').slice(0, 2).join('-');
  const now = Date.now();

  try {
    const result = await cached('odds:' + event, 45000, async () => {
      const obsStart = new Date(Math.max(day.start, now - 36 * 3600000)).toISOString();
      const [k, obs, hourly, om, mt] = await Promise.allSettled([
        getJson(`${KALSHI}/markets?` + new URLSearchParams({ event_ticker: event, limit: '100' })),
        now >= day.start ? getJson(`https://api.weather.gov/stations/${city.station}/observations?` + new URLSearchParams({ start: obsStart, limit: '500' })) : Promise.resolve(null),
        hourlyUrl(city).then(u => getJson(u)),
        getJson(openMeteoUrl(city), 10000),
        minuteTempSnapshot(req, city.key),
      ]);
      const val = <T,>(r: PromiseSettledResult<T>) => (r.status === 'fulfilled' ? r.value : null);
      const sources = {
        kalshi: k.status === 'fulfilled', nws_observations: obs.status === 'fulfilled' && !!obs.value,
        nws_hourly: hourly.status === 'fulfilled', open_meteo: om.status === 'fulfilled', minutetemp: !!val(mt),
      };
      const model = highDistribution({ ticker, now, nwsObservations: val(obs), nwsHourly: val(hourly), openMeteo: val(om), minuteTemp: val(mt) });
      const raw = Array.isArray(val(k)?.markets) ? val(k).markets : [];
      const contracts = raw.map((m: any) => normalizeContract(m, event)).filter(Boolean);
      return {
        event, retrieved: new Date(now).toISOString(), sources,
        city: { key: city.key, name: city.name, station: city.station },
        climate_day: { date: day.date, start: new Date(day.start).toISOString(), end: new Date(day.end).toISOString() },
        model: model && {
          hours_left: model.hoursLeft, over: model.over, dist: model.dist, current: model.current,
          running_high: model.running, forecast: model.blend, models: model.models, warnings: model.warnings,
        },
        contracts: model ? priceContracts(contracts, model.dist) : [],
        disclaimer: 'Uncertified estimate for information only. Not a recommendation to trade; never used for orders.',
      };
    });
    if (!result.model) return res.status(502).json({ ...result, error: 'Not enough weather data to estimate odds' });
    return res.status(200).json(result);
  } catch {
    return res.status(502).json({ error: 'Weather odds unavailable' });
  }
}
