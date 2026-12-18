// Run with Node 24 from frontend. No provider, credentials, network or execution.
// The included inputs are enough to recompute probabilities, picks and costs.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { btcRawProbability, evaluateBtcContract, evaluateBtcProbability } from '../api/_eval.ts';
import { blendForecast, calibratedWeatherDist, cityForTicker, climateDay,
  priceWeatherContract, weatherPredictors, weatherRawProbability, yesProbability } from '../src/weatherOdds.ts';
import { WEATHER_CALIBRATION } from '../src/weatherCalibration.ts';
import { forecast, paper } from './astra-backtest.mjs';

const read = async path => JSON.parse(await readFile(path, 'utf8'));
const save = (path, data) => writeFile(path, JSON.stringify(data, null, 2) + '\n');
const inputsPath = 'scripts/sample/model-inputs.json';
const summaryPath = 'src/modelComparison.json';
const event = r => r.ticker.split('-').slice(0, 2).join('-');
const twoSided = r => 0 < r.yesBid && r.yesBid < r.yesAsk && r.yesAsk < 1;
const isProbability = p => Number.isFinite(p) && p >= 0 && p <= 1;
const check = (valid, message) => { if (!valid) throw Error(message); };
const hour = 3600000;
const variants = ['prior', 'raw', 'blend', 'priorBlend', 'market'];
const strategies = variants.filter(name => name !== 'market');

function checkSettlement(r) {
  check(Date.parse(r.asOf) < Date.parse(r.close) && Date.parse(r.close) <= Date.parse(r.settledAt)
    && Date.parse(r.settledAt) <= Date.now() && [0, 1].includes(r.outcome), 'Invalid settlement ' + r.ticker);
}

// The market anchor is fixed for both generations. Neither raw model sees prices.
export function probabilities(prior, raw, bid, ask) {
  check([prior, raw, bid, ask].every(isProbability) && bid <= ask, 'Invalid probability or price');
  return { prior, raw, blend: (raw + bid + ask) / 3, priorBlend: (prior + bid + ask) / 3, market: (bid + ask) / 2 };
}

function signal({domain, ticker, strike, yesBid, yesAsk}, p) {
  if (domain === 'btc') {
    const {recommendedContracts: quantity, edge} = evaluateBtcProbability(p, yesAsk);
    return {side: quantity ? 'yes' : null, quantity, rank: Number(edge.toFixed(3))};
  }
  const {pick} = priceWeatherContract({
    ...strike, ticker, yes_bid: String(yesBid), yes_ask: String(yesAsk),
    no_ask: (1 - yesBid).toFixed(4), no_bid: (1 - yesAsk).toFixed(4),
  }, p, {dayAhead: true});
  return {side: pick?.toLowerCase() ?? null, quantity: pick ? 1 : 0};
}

function decisions(row, predictions) {
  const picks = Object.fromEntries(Object.entries(predictions)
    .filter(([name]) => name !== 'market').map(([name, p]) => [name, signal(row, p)]));
  return {...row, predictions, picks};
}

// At most one entry per hour. Ties retain distance-to-spot order.
// The legacy selector accepts zero bids. Exclude those contracts from the
// paired comparison, and require strict two-sided quotes in the re-screen.
function choose(rows, name) {
  return rows.filter(r => r.picks[name].quantity > 0)
    .sort((a, b) => b.picks[name].rank - a.picks[name].rank)[0];
}

export function bitcoinForecast({asOf, close, features, ranges}) {
  const start = Date.parse(asOf), end = Date.parse(close);
  check(features.minutes === 5 && end - start === 300000 && ranges.length === 5 &&
    new Set(ranges.map(event)).size === 1 && new Set(ranges.map(r => r.ticker)).size === ranges.length,
    'Invalid BTC hour ' + close);
  let distance = -1;
  const candidates = [];
  for (const {ticker, floor, cap, bid, ask} of ranges) {
    const row = {domain:'btc', ticker, asOf, close, yesBid:bid, yesAsk:ask};
    const d = Math.abs((floor + cap) / 2 - features.spot);
    check(ticker.startsWith('KXBTC-') && d >= distance, 'Invalid BTC ordering');
    distance = d;
    if (!isProbability(bid) || !isProbability(ask) || ask <= 0 || ask >= 1 || bid > ask) continue;
    const prior = evaluateBtcContract({strike_type:'between', floor_strike:floor, cap_strike:cap},
      features.spot, start, end, ask).pPoint;
    const raw = btcRawProbability({...features, floor, cap});
    candidates.push(decisions(row, probabilities(prior, raw, bid, ask)));
  }
  const primary = choose(candidates, 'prior') ?? candidates[0];
  const eligible = candidates.filter(twoSided);
  check(primary && eligible.length, 'Missing eligible BTC range ' + close);
  const screen = Object.fromEntries(strategies.map(name => [name, choose(eligible, name) ?? null]));
  return {primary, nearest:eligible[0], screen};
}

export function bitcoinEvent(input) {
  const result = bitcoinForecast(input);
  for (const {ticker, outcome, settledAt} of input.ranges) {
    checkSettlement({ticker, outcome, settledAt, asOf:input.asOf, close:input.close});
    for (const selected of [result.primary, result.nearest, ...Object.values(result.screen)]) {
      if (selected?.ticker === ticker) Object.assign(selected, {outcome, settledAt});
    }
  }
  return result;
}

function legacyWeather(strike, models) {
  const dist = blendForecast(models, 24);
  return dist && yesProbability(strike, {...dist, obsLo:null, obsHi:null});
}

// Preserve both model vintages to isolate calibration from the later forecast.
export function weatherForecast(r, fit = WEATHER_CALIBRATION) {
  const {ticker, asOf, yesBid, yesAsk, features} = r;
  const {strike, models, priorModels, run, priorRun, city} = features;
  const station = cityForTicker(ticker);
  const day = station && climateDay(ticker, station);
  const cutoff = Date.parse(asOf);
  check(day && station.key === city && day.start - cutoff === hour && twoSided(r) &&
    Date.parse(fit.lastSettlement) < Date.parse(fit.cutoff) && Date.parse(fit.cutoff) <= cutoff &&
    Date.parse(priorRun) === Date.parse(day.date) - 12 * hour &&
    fit.cycleUTC === 18 && Date.parse(run) === Date.parse(day.date) - 6 * hour &&
    Date.parse(run) <= cutoff - 10 * hour, 'Invalid weather cutoff or city ' + ticker);
  for (const m of [priorModels, models]) {
    check(m.length === 3 && weatherPredictors(m) && m.every(v => v.bias === 0.8 && v.mae === 2.2),
      'Invalid forecast inputs ' + ticker);
  }
  const prior = legacyWeather(strike, priorModels);
  const raw = weatherRawProbability(strike, calibratedWeatherDist(models, city, fit));
  const sameRunPrior = legacyWeather(strike, models);
  check(isProbability(sameRunPrior), 'Invalid weather control');
  const row = {domain:'weather', ticker, asOf, close:r.close, yesBid, yesAsk, strike};
  return decisions(row, {...probabilities(prior, raw, yesBid, yesAsk), sameRunPrior});
}

export function weatherEvent(r, fit = WEATHER_CALIBRATION) {
  checkSettlement(r);
  return {...weatherForecast(r, fit), settledAt:r.settledAt, outcome:r.outcome};
}

// The historical comparison and the forward test use the same correction.
// Never include observations that had yet to settle at the decision time.
export function rollingForecast(r, history, fit = WEATHER_CALIBRATION) {
  const base = weatherForecast(r, fit);
  const {models, city, strike} = r.features;
  const recent = history.filter(x => x.city === city && x.settled < Date.parse(r.asOf)).slice(-21);
  const dist = calibratedWeatherDist(models, city, fit);
  const correction = recent.reduce((s,x) => s + x.error, 0) / (7 + recent.length);
  const p = weatherRawProbability(strike, {...dist, mu:dist.mu + correction});
  check(isProbability(p), 'Invalid rolling forecast');
  base.predictions.rolling = p;
  base.picks.rolling = signal(base, p);
  return base;
}

export function weatherError(r, fit = WEATHER_CALIBRATION) {
  checkSettlement(r);
  const settled = Date.parse(r.highSettledAt);
  check(Number.isInteger(r.high) && settled >= Date.parse(r.settledAt) && settled <= Date.now(),
    'Invalid settled weather observation ' + r.ticker);
  const {city, models} = r.features;
  const dist = calibratedWeatherDist(models, city, fit);
  return {city, settled, error:r.high - dist.mu};
}

export function rollingWeather(rows, fit = WEATHER_CALIBRATION) {
  const records = [...rows].sort((a,b) => Date.parse(a.asOf) - Date.parse(b.asOf));
  const history = [];
  return records.map(r => {
    const base = rollingForecast(r, history, fit);
    history.push(weatherError(r, fit));
    return {...base, settledAt:r.settledAt, outcome:r.outcome};
  });
}

function trade(row, name) {
  return {yesAsk:row.yesAsk, yesBid:row.yesBid, outcome:row.outcome, ...row.picks[name]};
}
function score(rows, name) {
  const {accuracy, brier, logLoss} = forecast(rows, r => r.predictions[name]);
  const orders = name === 'market' ? null : rows.map(r => trade(r, name));
  const fixed = orders && orders.filter(r => r.side).map(r => ({...r, quantity:1}));
  return {accuracy, brier, logLoss, paper: orders && paper(orders), oneContract: fixed && paper(fixed)};
}
function group(rows) {
  check(rows.length, 'Empty evaluation group');
  const dates = rows.map(r => r.asOf.slice(0, 10)).sort();
  return {n:rows.length, start:dates[0], end:dates.at(-1), ...Object.fromEntries(variants.map(name => [name, score(rows, name)]))};
}

function btcDiagnostics(hours) {
  return {
    btcHours: hours.length,
    excluded: hours.filter(h => !twoSided(h.primary)).map(h => h.primary.ticker),
    nearestBtc: group(hours.map(h => h.nearest)),
    rescreenBtc: Object.fromEntries(strategies.map(name => [name,
      paper(hours.map(h => h.screen[name]).filter(Boolean).map(r => trade(r, name)))])),
  };
}

function cohort(rows, hours) {
  const btc = rows.filter(r => r.domain === 'btc');
  const weather = rows.filter(r => r.domain === 'weather');
  const summary = {all:group(rows), btc:group(btc), weather:{
    ...group(weather), sameRunPrior:score(weather, 'sameRunPrior'), rolling:score(weather, 'rolling'),
  }};
  const diagnostics = {
    ...btcDiagnostics(hours),
    sameRunPriorWeather: score(weather, 'sameRunPrior'),
  };
  return {summary, diagnostics};
}

export function compare(inputs, originals) {
  const previous = new Map(originals.map(r => [event(r), r]));
  const seen = new Set();
  const original = r => previous.has(event(r));
  const hours = inputs.btc.map(bitcoinEvent);
  const rows = [...hours.map(h => h.primary), ...rollingWeather(inputs.weather)];
  for (const r of rows) {
    const key = event(r);
    check(!seen.has(key), 'Duplicate event ' + key);
    seen.add(key);
    if (!original(r)) {
      const first = Math.min(...originals.filter(x => x.domain === r.domain).map(x => Date.parse(x.asOf)));
      check(Date.parse(r.asOf) < first, 'Unexpected event outside additional study period ' + key);
      continue;
    }
    const saved = previous.get(key);
    const replay = {...r, ...r.picks.prior, baseline:r.predictions.prior};
    for (const field of ['domain','ticker','asOf','close','settledAt','yesAsk','yesBid','outcome','baseline','side','quantity']) {
      check(saved[field] === replay[field], 'Historical mismatch ' + key + ' ' + field);
    }
  }
  const cohorts = {}, diagnostics = {};
  for (const key of ['prior', 'fresh']) {
    const selected = r => original(r) === (key === 'prior');
    const sample = rows.filter(r => selected(r) && twoSided(r));
    if (key === 'prior') check(sample.length === originals.length, 'Missing original events');
    const result = cohort(sample, hours.filter(h => selected(h.primary)));
    cohorts[key] = result.summary;
    diagnostics[key] = result.diagnostics;
  }
  // An earlier BTC week was added after checking position-size sensitivity.
  // Keep this replication separate from both original comparisons.
  let weekRows = [];
  if (inputs.week) {
    const week = inputs.week.map(bitcoinEvent);
    const begin = Math.min(...hours.map(h => Date.parse(h.primary.asOf)));
    for (const {primary} of week) {
      check(Date.parse(primary.asOf) < begin && !seen.has(event(primary)), 'Overlapping BTC replication');
      seen.add(event(primary));
    }
    weekRows = week.map(h => h.primary).filter(twoSided);
    diagnostics.week = {...btcDiagnostics(week), btc:group(weekRows)};
  }
  return {summary:{version:1, cohorts, week:diagnostics.week?.btc}, diagnostics, rows:rows.filter(twoSided), weekRows};
}

export async function run(inputs = null) {
  const originals = (await Promise.all(['settled', 'holdout'].map(key => read('scripts/sample/' + key + '.json')))).flat();
  return compare(inputs ?? await read(inputsPath), originals);
}

async function pack(dir) {
  const btc = await read(join(dir, 'btc-screen.json'));
  const weather = (await read(join(dir, 'weather.json'))).map(row => {
    const {ticker, asOf, close, settledAt, outcome, high, highSettledAt, yesBid, yesAsk, features} = row;
    const {strike, models, priorModels, run, priorRun, city} = features;
    const entry = {ticker, asOf, close, settledAt, outcome, high, highSettledAt, yesBid, yesAsk, features:{strike, models, priorModels, run, priorRun, city}};
    const {predictions} = weatherEvent(entry);
    check(predictions.raw === row.raw && predictions.prior === row.baseline, 'Weather input mismatch ' + ticker);
    return entry;
  });
  const week = await read(join(dir, 'btc-week.json'));
  return {btc, weather, week};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  check(!args.length || (args.length === 1 && args[0] === '--write') || (args.length === 2 && args[0] === '--pack'),
    'Usage: npm run backtest:models -- [--write | --pack DIRECTORY]');
  const inputs = args[0] === '--pack' ? await pack(args[1]) : null;
  const report = await run(inputs);
  await mkdir('data', {recursive:true});
  await save('data/model-replay.json', report);
  if (inputs) {
    // One record per line keeps the historical inputs diffable.
    const lines = rows => rows.map(row => JSON.stringify(row)).join(',\n');
    await writeFile(inputsPath, '{"btc":[\n' + lines(inputs.btc) + '\n],"weather":[\n' + lines(inputs.weather) + '\n],"week":[\n' + lines(inputs.week) + '\n]}\n');
  }
  if (inputs || args[0] === '--write') await save(summaryPath, report.summary);
  for (const [name, cohort] of Object.entries(report.summary.cohorts)) {
    for (const domain of ['all','btc','weather']) {
      const g = cohort[domain];
      console.log(name, domain, g.n);
      console.table((domain === 'weather' ? [...variants,'sameRunPrior','rolling'] : variants).map(model => {
        const {accuracy, brier, logLoss, paper} = g[model];
        return {model, accuracy, brier, logLoss, trades:paper?.trades, wins:paper?.wins,
          net:paper?.net, withSlippage:paper?.netWithHalfCentSlippage};
      }));
    }
  }
  const week = report.diagnostics.week;
  if (week) {
    console.log('Earlier Bitcoin replication,', week.btc.n, 'matched from', week.btcHours, 'hours');
    console.table(variants.map(model => {
      const {accuracy, brier, paper, oneContract} = week.btc[model];
      return {model, accuracy, brier, trades:paper?.trades, net:paper?.net, single:oneContract?.net};
    }));
  }
  console.log('Full scores, diagnostics and individual forecasts in data/model-replay.json');
}
