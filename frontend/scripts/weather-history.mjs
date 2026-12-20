// Reconstruct a day-ahead, public-forecast-only subset of the weather odds model.
// Usage: node scripts/weather-history.mjs YYYY-MM-DD YYYY-MM-DD output-dir [--enrich]
// Node 24.5+ behind a proxy: add --use-env-proxy before the script name.
// Save output-dir/raw for offline replay after Kalshi rotates its recent data.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { CITIES, climateDay, highDistribution, priceContracts, SETTLE_SHIFT_P } from '../src/weatherOdds.ts';
import { extraSnapshot, supplementalEvidence } from './weather-evidence.mjs';

const HOUR = 3600000;
const CITIES_USED = [CITIES.nyc, CITIES.chi, CITIES.mia, CITIES.lax];
const MODELS = ['gfs_global', 'ecmwf_ifs025', 'icon_global'];
const KALSHI = 'https://api.elections.kalshi.com/trade-api/v2';
const iso = t => new Date(t).toISOString();
const check = (condition, message) => { if (!condition) throw new Error(message); };

export function schedule(date, city) {
  const month = new Date(date).toLocaleString('en-US', { timeZone: 'UTC', month: 'short' }).toUpperCase();
  const event = city.series + '-' + date.slice(2, 4) + month + date.slice(-2);
  const day = climateDay(event, city);
  check(day?.date === date, 'Date must fall in 2000-2099');
  const now = day.start - HOUR;  // 23:00 local standard time on the preceding day.
  const run = iso(Date.parse(date) - 12 * HOUR).slice(0, 16);
  const sources = [
    `${KALSHI}/markets?event_ticker=${event}&limit=100`,
    `${KALSHI}/series/${city.series}/events/${event}/candlesticks?start_ts=${(now-HOUR)/1000}&end_ts=${now/1000}&period_interval=60`,
    `https://single-runs-api.open-meteo.com/v1/forecast?latitude=${city.lat}&longitude=${city.lon}&hourly=temperature_2m&models=${MODELS.join(',')}&run=${run}&temperature_unit=fahrenheit&timezone=GMT`,
  ];
  return { city, event, day, now, run, sources };
}

export async function retrieve(url) {
  for (let i = 0; ; ++i) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(20000), redirect: 'error' });
      // Open-Meteo uses 400 to report an unavailable run. Keep that response
      // with the other inputs so the same exclusions reproduce offline.
      if (res.status === 400 && new URL(url).hostname === 'single-runs-api.open-meteo.com') {
        const body = await res.json();
        if (body.error && body.reason?.includes('requested model run is not available')) return body;
      }
      check(res.ok, `HTTP ${res.status} ${url}`);
      return await res.json();
    } catch (error) {
      if (i >= 2) throw error;
      await delay(1000 * 2 ** i);
    }
  }
}

async function snapshot(dir, event, sources) {
  const path = join(dir, 'raw', event + '.json');
  try {
    const saved = JSON.parse(await readFile(path, 'utf8'));
    check(JSON.stringify(saved.sources) === JSON.stringify(sources), 'Snapshot URLs differ');
    return saved.data;
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const data = await Promise.all(sources.map(retrieve));
  await writeFile(path, JSON.stringify({ sources, fetchedAt: iso(Date.now()), data }));
  return data;
}

async function main(start, end, dir, option) {
  const dateOK = d => /^20\d\d-\d\d-\d\d$/.test(d) && Number.isFinite(Date.parse(d)) && iso(Date.parse(d)).startsWith(d);
  const enriched = option === '--enrich';
  check(dir && dateOK(start) && dateOK(end) && start <= end && (!option || enriched),
    'Usage: node scripts/weather-history.mjs YYYY-MM-DD YYYY-MM-DD output-dir [--enrich]');
  await mkdir(join(dir, 'raw'), { recursive: true });
  const rows = [], excluded = [];
  for (let t = Date.parse(start); t <= Date.parse(end); t += 24 * HOUR) {
    const date = iso(t).slice(0, 10);
    for (const city of CITIES_USED) {
      const plan = schedule(date, city);
      let data, baseline;
      try {
        data = await snapshot(dir, plan.event, plan.sources);
        baseline = reconstruct(plan, data);
      } catch (e) {
        excluded.push({ event: plan.event, reason: e.message });
        console.error(plan.event, e.message);
        continue;
      }
      // Enrichment is outside the selection logic. Failures must never silently
      // shrink the comparison cohort or substitute a different contract.
      rows.push(enriched ? reconstruct(plan, data, await extraSnapshot(dir, plan)) : baseline);
    }
    console.error(date, rows.length, 'included,', excluded.length, 'excluded so far');
  }
  const metadata = {
    start, end, cities: CITIES_USED.map(c => c.key), models: MODELS,
    enriched,
    timing: 'Previous day 12 UTC forecast run. Quote at 23:00 local standard time, before the climate day. No NWS or minuteTemp.',
    availability: 'Prior run initialized 16–19 hours before decision. Precise first-publication timestamps unavailable. All three models require 24 hourly values.',
    selection: 'One per event. Highest two-sided YES midpoint, then ascending ticker. No conditioning on pick or outcome.',
    included: rows.length, picks: rows.filter(r => r.side).length, excluded,
  };
  await writeFile(join(dir, 'selection.json'), JSON.stringify(metadata, null, 2) + '\n');
  await writeFile(join(dir, 'rows.json'), JSON.stringify(rows, null, 2) + '\n');
  check(rows.length, 'No usable rows. See selection.json.');
}

// Kalshi supplies parallel arrays of market tickers and their candle histories.
// Only the exact, completed hourly close is eligible. A final market's last price,
// final quote or other hindsight field must never be substituted.
function favorite(event, now, candles) {
  const tickers = candles?.market_tickers, series = candles?.market_candlesticks;
  check(Array.isArray(tickers) && Array.isArray(series) && tickers.length === series.length &&
    new Set(tickers).size === tickers.length, 'Invalid candle mapping');
  const choices = [];
  for (const [i, ticker] of tickers.entries()) {
    check(ticker.startsWith(event + '-'), 'Different event in candle response');
    const bars = series[i].filter(c => c.end_period_ts === now / 1000);
    if (bars.length !== 1) continue;
    const yes_bid = bars[0].yes_bid?.close_dollars, yes_ask = bars[0].yes_ask?.close_dollars;
    if (![yes_bid, yes_ask].every(p => typeof p === 'string' && /^0\.\d{1,4}$/.test(p))) continue;
    const bid = Math.round(10000 * Number(yes_bid)), ask = Math.round(10000 * Number(yes_ask));
    if (bid > 0 && bid < ask && ask < 10000) choices.push({
      ticker, yes_bid, yes_ask, no_bid: (1 - ask / 10000).toFixed(4), no_ask: (1 - bid / 10000).toFixed(4),
      rank: bid + ask,
    });
  }
  check(choices.length, 'No two-sided candle at cutoff');
  return choices.sort((a, b) => b.rank - a.rank || a.ticker.localeCompare(b.ticker))[0];
}

// Pure sampling steps shared by historical replay and forward capture. Only
// public market terms and the exact cutoff quote can leave this function.
export function contractAtCutoff({event,now}, listing, candles) {
  const quote = favorite(event, now, candles);
  const market = listing.markets.find(m => m.ticker === quote.ticker && m.event_ticker === event);
  check(market && Date.parse(market.open_time) <= now && now < Date.parse(market.close_time), 'Missing or closed favorite');
  return {
    contract: { ...quote, strike_type:market.strike_type,
      floor_strike:market.floor_strike ?? null, cap_strike:market.cap_strike ?? null },
    close:market.close_time,
  };
}

export function forecastAtCutoff({city,event,day,now,run}, weather, newer=false) {
  if (weather?.error) throw new Error(weather.reason || 'Missing archived run');
  const cycle = Date.parse(run+'Z') + (newer ? 6 : 0)*HOUR;
  const times = weather?.hourly?.time;
  check(weather?.utc_offset_seconds === 0 && Array.isArray(times) &&
    times[0] === iso(cycle).slice(0,16) && cycle <= now - (newer ? 10 : 16)*HOUR, 'Wrong forecast initialization');
  check(Number.isFinite(weather.latitude) && Number.isFinite(weather.longitude) &&
    Math.abs(weather.latitude-city.lat)<0.3 && Math.abs(weather.longitude-city.lon)<0.3, 'Wrong forecast location');
  const target = Array.from({ length:24 }, (_, i) => iso(day.start + i*HOUR).slice(0,16));
  const indices = target.map(t=>times.indexOf(t));
  check(indices.every((index,i)=>index>=0 && times.lastIndexOf(target[i])===index), 'Missing or ambiguous forecast hour');
  const hourly = {time:target};
  for (const id of MODELS) {
    const key = 'temperature_2m_' + id;
    const temps = indices.map(i=>weather.hourly[key]?.[i]);
    check(weather.hourly_units?.[key] === '°F' && temps.every(Number.isFinite), 'Missing complete forecast for ' + id);
    hourly[key] = temps;
  }
  // Preserve the unit/time metadata already verified above for the shared
  // input validator. Forecast values and archived run selection are unchanged.
  const model=highDistribution({ticker:event, now, openMeteo:{hourly, hourly_units:weather.hourly_units, utc_offset_seconds:weather.utc_offset_seconds}});
  check(model?.models.length === MODELS.length, 'No model distribution');
  return model;
}

export function reconstruct(plan, [listing, candles, weather], extra=null) {
  const {city, now, run, sources} = plan;
  const {contract} = contractAtCutoff(plan, listing, candles);
  const market = listing.markets.find(m => m.ticker === contract.ticker);
  const model = forecastAtCutoff(plan,weather);
  const [priced] = priceContracts([contract], model.dist, { dayAhead: true, peakPassed: false });
  check(Number.isFinite(priced.model_yes), 'Unsupported strike');
  const maxima = model.models.map(m => m.label + ' ' + (m.max - m.bias).toFixed(1)).join(', ');
  const evidence = [
    `Daily high at ${city.name} (${city.station}), YES for ${market.yes_sub_title} Fahrenheit. Climate day starts in one hour.`,
    `Prior 12 UTC archived runs, ${(now - Date.parse(run + 'Z')) / HOUR} hours old. Max hourly forecasts (°F) over all 24 hours: ${maxima}.`,
    `Default peak adjustment +${model.models[0].bias.toFixed(1)} °F. Blended mean ${model.dist.mu.toFixed(2)} °F, standard deviation ${model.dist.sigma.toFixed(2)} °F. No station readings or measured bias corrections.`,
  ];
  if (extra) {
    evidence[2] = 'Baseline only. ' + evidence[2];
    if (market.rules_primary?.includes('The Weather Company')) {
      evidence.push(`Kalshi specifies The Weather Company for settlement. The baseline puts ${100 * SETTLE_SHIFT_P}% weight on a one-degree shift in each direction. Prior station readings do not establish the settlement value.`);
    }
    evidence.push(...supplementalEvidence(plan, model, contract, extra.data));
  }
  // Join the label only after selection, probability estimation and signal generation.
  const settled = Date.parse(market.settlement_ts);
  check(market.status === 'finalized' && ['yes', 'no'].includes(market.result) &&
    Date.parse(market.close_time) <= settled && settled <= Date.now(), 'Missing final settlement');
  return {
    ticker: priced.ticker, asOf: iso(now), close: market.close_time, settledAt: market.settlement_ts,
    domain: 'weather', baseline: priced.model_yes, yesAsk: priced.yes_ask, yesBid: priced.yes_bid,
    side: priced.pick?.toLowerCase() ?? null, quantity: priced.pick ? 1 : 0,
    outcome: Number(market.result === 'yes'), evidence,
    sources: extra ? [...sources, ...extra.urls, 'https://open-meteo.com/en/docs/single-runs-api'] : sources,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(...process.argv.slice(2));
}
