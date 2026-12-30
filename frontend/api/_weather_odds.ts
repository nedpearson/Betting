// Information-only odds for Kalshi daily-high weather markets. Read-only public data
// plus the private minuteTemp bridge; no Kalshi credentials, no order routing.
import { CITIES, OPEN_METEO_MODELS, minuteCities, cityForTicker, climateDay, localDay, highDistribution, parseNwsObservations, peakPassed, priceContracts, priceWeatherContract, yesProbability, type City } from '../src/weatherOdds.js';
import { ladder } from './_weatherLadder.mjs';
import { minuteHighEvidence, minuteReading, minuteRolloverAt } from '../src/minuteEvidence.js';
import { stationDay } from '../src/stationDay.mjs';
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
const pending = new Map<string, Promise<any>>();

// The board already fetches the entire open weather series. Reuse a complete
// response for 15s, measured from the original fetch, never from the cache hit.
export function rememberWeatherSeries(series:string, page:any, at:number) {
  if (!/^KXHIGH[A-Z]+$/.test(series) || !Array.isArray(page?.markets) || page.cursor !== '' ||
      !Number.isFinite(at) || Date.now()-at >= 15000 || at>Date.now()) return;
  const byEvent = new Map<string,any[]>();
  for (const row of page.markets) {
    const event = row?.event_ticker;
    if (typeof event!=='string' || !event.startsWith(series+'-') || !normalizeContract(row,event)) return;
    if (!byEvent.has(event)) byEvent.set(event,[]);
    byEvent.get(event)!.push(row);
  }
  for (const [event,markets] of byEvent) {
    const key='kalshi:'+event;
    if ((cache.get(key)?.at ?? 0) >= at) continue;
    if (cache.size >= 80) cache.delete(cache.keys().next().value!);
    cache.set(key,{at,data:{fetchedAt:new Date(at).toISOString(),feed:{markets}}});
  }
}

async function cached<T>(key: string, ttl: number, fn: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.data;
  const running = pending.get(key);
  if (running) return running;
  const start = Date.now();
  const operation = fn().then(data => {
    if (cache.size >= 80) cache.delete(cache.keys().next().value!);
    if ((cache.get(key)?.at ?? 0) < start) cache.set(key, { at: start, data });
    return data;
  }).finally(() => pending.delete(key));
  pending.set(key,operation);
  return operation;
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

export function openMeteoUrl(city: City) {
  return 'https://api.open-meteo.com/v1/forecast?' + new URLSearchParams({
    latitude: String(city.lat), longitude: String(city.lon), hourly: 'temperature_2m', models: OPEN_METEO_MODELS.join(','),
    temperature_unit: 'fahrenheit', timezone: 'GMT', past_days: '1', forecast_days: '3',
  });
}

type Day = NonNullable<ReturnType<typeof climateDay>>;

// A future contract can use station error history, never today's observations.
// Match the private evidence timestamp window without requiring a live high.
function stationScores(snapshot: any, city: City, now: number) {
  const stamp = snapshot?.retrieved;
  const fetched = typeof stamp === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(stamp) ? Date.parse(stamp) : NaN;
  if (snapshot?.station !== city.station || !(fetched >= localDay(city, now).day.start &&
      fetched <= now && now - fetched <= 10 * 60000) || !Array.isArray(snapshot.scores) ||
      snapshot.scores.some((row: any) => row?.station != null && row.station !== city.station)) return null;
  // modelMaxes checks each model's identity, sample size, bias and error.
  return { scores: snapshot.scores };
}

export async function readStationDay(city: City, day: Day) {
  // One budget for the whole chain. Do not follow redirects beyond the verified station URL.
  const signal = AbortSignal.timeout(8000);
  const station = 'https://api.weather.gov/stations/' + city.station;
  let measuredFloor = -Infinity;
  const pages = await stationDay({ city, day }, async (url: string) => {
    signal.throwIfAborted();
    const r = await fetch(url, { headers: { Accept: 'application/geo+json, application/json', 'User-Agent': UA },
      cache: 'no-store', credentials: 'omit', redirect: 'error', signal });
    if (!r.ok) throw Error('NWS station unavailable');
    const body = await r.json(), received = Date.now();
    // One valid measurement can disprove a daily high even when a gap or
    // failed continuation prevents using the page as a full-day baseline.
    // Check timestamps at receipt so future readings cannot age into a cache hit.
    if (Array.isArray(body?.features) && body.features.length <= 500) {
      const features = body.features.filter((f: any) => f?.properties?.station === station);
      for (const o of parseNwsObservations({ features }, day.start, day.end, received))
        measuredFloor = Math.max(measuredFloor, o.lo);
    }
    return { body, receipt: { url, received: new Date(received).toISOString() } };
  }).catch(error => {
    if (!Number.isFinite(measuredFloor)) throw error;
    return null; // Veto only. Never pass incomplete pages to stationCoverage or pricing.
  });
  return { body: pages?.body ?? null, pages: pages?.receipts.length ?? 0, measuredFloor };
}

// Raw timestamps can hide missing temperatures or failed quality checks.
// Recheck the usable observations and their age even on a 15-second cache hit.
export function stationCoverage(city: City, day: Day, now: number, data: Awaited<ReturnType<typeof readStationDay>> | null) {
  const obs = parseNwsObservations(data?.body, day.start, day.end, now);
  const ttl = (city.key === 'nyc' ? 90 : 20) * 60000;
  const complete = obs.length > 0 && now - obs[0].time < ttl &&
    obs.every((o, i) => o.time - (obs[i + 1]?.time ?? day.start) <= 90 * 60000);
  return {
    status: now < day.start ? 'not_started' : now >= day.end ? 'ended' : complete ? 'complete' : 'unavailable',
    pages: data?.pages ?? 0, observations: obs.length, latest_at: obs.length ? new Date(obs[0].time).toISOString() : null,
  };
}

export async function weatherOdds(req: any, res: any, privateFeed = true) {
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  const ticker = req.query?.ticker;
  if (typeof ticker !== 'string' || !/^[A-Z0-9_.-]{1,128}$/.test(ticker)) return res.status(400).json({ error: 'Invalid ticker' });
  const city = cityForTicker(ticker);
  if (!city) return res.status(404).json({ error: 'No supported daily-high city for this market', supported: Object.values(CITIES).map(c => c.series) });
  const day = climateDay(ticker, city);
  if (!day) return res.status(400).json({ error: 'Could not read the market date' });
  const event = ticker.split('-').slice(0, 2).join('-');
  const requestedAt = Date.now();

  try {
    // Live inputs (prices, station readings, minuteTemp) are reused for at most 15 s;
    // slow-moving forecasts for 10 min. The model itself is recomputed on every request
    // with the current time, so hours left and probabilities move minute by minute.
    const needObservations = requestedAt >= day.start && requestedAt < day.end;
    const covered = privateFeed && minuteCities.some(key => key === city.key);
    const token = req.headers?.['x-vercel-oidc-token'];
    const settle = <T,>(p: Promise<T>) => p.then(v => ({ ok: true as const, v }), () => ({ ok: false as const, v: null }));
    const [k, obs, hourly, om, mt] = await Promise.all([
      settle(cached('kalshi:' + event, 15000, async () => ({
        fetchedAt: new Date(requestedAt).toISOString(),
        feed: await getJson(`${KALSHI}/markets?` + new URLSearchParams({ event_ticker: event, limit: '100' })),
      }))),
      needObservations ? settle(cached('obs:' + city.key + ':' + day.date, 15000, () => readStationDay(city, day))) : Promise.resolve({ ok: true as const, v: null }),
      settle(cached('hourly:' + city.key, 600000, async () => ({ feed: await hourlyUrl(city).then(u => getJson(u)), fetchedAt: new Date(Date.now()).toISOString() }))),
      settle(cached('om:' + city.key, 600000, async () => ({ feed: await getJson(openMeteoUrl(city), 10000), fetchedAt: new Date(Date.now()).toISOString() }))),
      covered && typeof token === 'string' && token ? settle(cached('mt:' + localDay(city, requestedAt).event, 15000, () => minuteTempSnapshot(req, city.key)))
        : Promise.resolve({ok: false, v: null}),
    ]);
    const now = Date.now();
    const inProgress = now >= day.start && now < day.end;
    const nws_coverage = stationCoverage(city, day, now, obs.v);
    // Station telemetry belongs to the current climate day, even on tomorrow's card.
    // Only the contract-day branch below can send observations into pricing.
    const live = covered && mt.v ? minuteHighEvidence(mt.v, city.key, now) : null;
    const reading = mt.v?.observation;
    const point = covered && mt.v ? minuteReading(mt.v, city.key, now) : null;
    const station = point && { ...point, high_f: live?.summary.high ?? null };
    const rollover = covered && inProgress && !point ? minuteRolloverAt(mt.v, city.key, now) : null;
    const stationInfo = {
      event, retrieved: new Date(now).toISOString(),
      city: { key: city.key, name: city.name, station: city.station },
      ...(station && { minute_station: station }),
      ...(rollover && { minute_rollover_at: rollover }),
    };
    const evidence = inProgress && point && live ? live : null;
    const scores = covered ? stationScores(mt.v, city, now) : null;
    const sources = { kalshi: k.ok, nws_observations: nws_coverage.status === 'complete', nws_hourly: hourly.ok, open_meteo: om.ok,
      minutetemp: !!station || !!scores?.scores.length };
    const high = evidence?.summary;
    const disagreement = high && high.report !== null && high.rounded !== high.report
      ? { source: high.source, report: high.report, rounded: high.rounded } : null;
    // Use exactly the station report checked above. An older or foreign report
    // must never override it, even if that other report contains a higher value.
    const minuteTemp = evidence
      ? { ...scores, observation: reading, reports: evidence.latest ? [evidence.latest] : [] }
      : scores;
    const publicInputs = { ticker, now, nwsObservations: sources.nws_observations ? obs.v?.body : null,
      nwsHourly: hourly.v?.feed, openMeteo: om.v?.feed };
    const estimate = highDistribution({ ...publicInputs, minuteTemp });
    // A current private reading alone cannot stand in for the full climate-day high.
    // highDistribution only labels a fresh, same-day high as minuteTemp.
    const missingDay = inProgress && !sources.nws_observations && estimate?.readings !== 'minuteTemp';
    const model = missingDay || now >= day.end ? null : estimate;
    const raw = Array.isArray(k.v?.feed?.markets) ? k.v.feed.markets : [];
    const contracts = raw.map((m: any) => normalizeContract(m, event)).filter(Boolean);
    const byTicker = new Map<string, ReturnType<typeof normalizeContract>>(contracts.map((c: any) => [c.ticker, c]));
    // Never collapse a duplicate, drop a malformed market, or use a sibling
    // bracket as a substitute for a requested contract.
    if (!contracts.length || k.v?.feed?.cursor || contracts.length !== raw.length || byTicker.size !== contracts.length ||
        (ticker !== event && !byTicker.has(ticker))) {
      return res.status(502).json({ ...stationInfo, error:'Complete weather quotes are unavailable. No pick.'});
    }
    // Replay the same station, forecast vintage and cutoff without any private
    // readings, reports or bias scores. Missing observations are never a baseline.
    const quotedAt = Date.parse(k.v?.fetchedAt ?? '');
    const adjustedModels = now < day.start && minuteTemp && model
      ? model.models.filter(m => m.biasSource === 'measured').length : 0;
    const pairedHigh = high && !evidence.wrongStation && !disagreement && sources.nws_observations &&
      model?.readings === 'minuteTemp' && model.running?.report === high.report;
    const baseline = (pairedHigh || adjustedModels > 0) && quotedAt <= now && now - quotedAt < 15000
      ? highDistribution(publicInputs) : null;
    // Only promote a same-day MinuteTemp comparison after verifying all six
    // Kalshi settlement rules. Expose enough to cover holes in the tracked list.
    // Sampling can miss a short peak. A reliably higher measured temperature,
    // even on a partially covered day, contradicts the private running high.
    const publicHighConflict = model?.readings === 'minuteTemp' && model.running &&
      (obs.v?.measuredFloor ?? -Infinity) > model.running.hi + 1e-8;
    // Check settlement terms independently of private coverage. A day-ahead
    // or public-only forecast must pass the same station/date/strike checks.
    let termsVerified = false;
    let termsHold = 'Waiting for six open contracts with matching settlement terms.';
    // Listings can omit these fields. Reject explicit contradictions before
    // recording a simulated $1 contract that paperSettlement cannot resolve.
    if (raw.some((m: any) => {
      const dollars = m.notional_value_dollars;
      return (m.series_ticker != null && m.series_ticker !== city.series) ||
        (m.notional_value != null && m.notional_value !== 100) ||
        (dollars != null && dollars !== 1 && !(typeof dollars === 'string' && /^1(?:\.0{1,4})?$/.test(dollars)));
    })) {
      termsHold = 'Contract series or $1 payout mismatch.';
    } else if (now < day.end - 60000 && raw.every((m: any) => m.status === 'active' && !m.result && !m.settlement_ts &&
          !m.expiration_value && Date.parse(m.open_time) <= now)) {
      try {
        ladder(localDay(city, day.start), k.v?.feed);
        termsVerified = true;
      } catch (error) {
        if (error instanceof Error && ['Incomplete market list', 'Unexpected strike', 'Contract identity or close mismatch',
          'Unsupported settlement rule', 'Overlapping or missing bracket'].includes(error.message)) termsHold = error.message + '.';
      }
    }
    const minuteHold = !termsVerified ? termsHold
      : !inProgress ? 'The station day has not started.'
      : rollover ? 'Station reporting. Waiting for the first reading of the new climate day.'
      : !high || model?.readings !== 'minuteTemp' || model.current?.source !== 'minuteTemp' ? 'Waiting for a fresh MinuteTemp high and temperature.'
      : evidence?.wrongStation ? 'A report belongs to another station.'
      : publicHighConflict || disagreement || model.running?.report !== high.report ? 'High readings disagree between station sources.'
      : !(quotedAt <= now && now - quotedAt < 15000) ? 'Waiting for a price snapshot taken within 15 seconds of the weather check.'
      : null;
    // Never silently replace the owner's required input with public-only odds.
    // A day-ahead projection needs measured model history, not a future high.
    const inputHold = !covered ? null : now < day.start
      ? adjustedModels ? null : 'Waiting for verified MinuteTemp history for this station.'
      : inProgress ? minuteHold : null;
    const minuteBoard = !minuteHold && high ? {
      high_f: high.high,
      markets: contracts.map(({ticker, event_ticker, title, yes_sub_title, status, close_time, yes_bid, yes_ask, no_bid, no_ask, spread}) => ({
        ticker, event_ticker, title, yes_sub_title, status, close_time, yes_bid, yes_ask, no_bid, no_ask, spread,
        category:'Weather', is_stale:false, fetched_at:k.v!.fetchedAt,
      })),
    } : null;
    const pricing = { peakPassed: peakPassed(day, now), dayAhead: now < day.start };
    const result = {
      terms_verified: termsVerified,
      ...(!termsVerified && {terms_hold: termsHold}),
      ...(inputHold && {minute_hold: inputHold}),
      ...(minuteBoard && {minute_board: minuteBoard}),
      ...stationInfo, quotes_fetched_at: k.v?.fetchedAt ?? null, sources, nws_coverage,
      validation: { status: 'research_only', reason: 'Live weather probabilities have not been validated against enough out-of-sample settlements.' },
      climate_day: { date: day.date, start: new Date(day.start).toISOString(), end: new Date(day.end).toISOString() },
      model: model && {
        ...(adjustedModels > 0 && { minute_adjusted_models: adjustedModels }),
        ...(disagreement && { minute_high_conflict: disagreement }),
        ...(publicHighConflict && { public_high_conflict: true }),
        hours_left: model.hoursLeft, over: model.over, dist: model.dist, current: model.current, readings: model.readings,
        running_high: model.running, forecast: model.blend, models: model.models, warnings: model.warnings,
        forecast_inputs: { ...model.forecast_inputs, nws_fetched_at: hourly.v?.fetchedAt ?? null, open_meteo_fetched_at: om.v?.fetchedAt ?? null },
      },
      contracts: model ? priceContracts(contracts, model.dist, pricing).map(row => {
        const source = byTicker.get(row.ticker);
        // Compare this exact YES bracket only. The client rechecks book freshness
        // and agreement with the selected market before showing a change.
        const paired = !publicHighConflict && baseline?.blend && (adjustedModels > 0 || baseline.running) && source && row.ticker.startsWith(event + '-') &&
          row.model_yes !== null && !row.conflict &&
          (source.status === 'active' || source.status === 'open') && source.close_time && Date.parse(source.close_time) > now &&
          row.yes_bid !== null && row.yes_ask !== null && row.yes_bid > 0 && row.yes_bid < row.yes_ask && row.yes_ask < 1 &&
          row.no_ask !== null && Math.abs(row.no_ask + row.yes_bid - 1) < 1e-8 &&
          (row.no_bid === null || Math.abs(row.no_bid + row.yes_ask - 1) < 1e-8)
          ? priceWeatherContract(source, yesProbability(source, baseline.dist), pricing) : null;
        return { ...row, pick: null, holdReason: 'Live weather probabilities have not been validated against enough out-of-sample settlements.',
          ...(paired && !paired.conflict && paired.model_yes !== null && { without_minutetemp_yes: paired.model_yes }),
          status: source?.status ?? null, close_time: source?.close_time ?? null };
      }) : [],
      disclaimer: 'Uncertified estimate for information only. Not a recommendation to trade; never used for orders.',
    };
    if (!result.model) return res.status(502).json({ ...result, error: missingDay
      ? covered ? 'Waiting for a fresh MinuteTemp reading and high for this station day.' : 'Incomplete station coverage for today’s high. No estimate.'
      : now >= day.end ? 'The climate day has ended.' : 'Not enough weather data to estimate odds' });
    return res.status(200).json(result);
  } catch {
    return res.status(502).json({ error: 'Weather odds unavailable' });
  }
}
