import type { Market } from './types.js';
import { cityForTicker, climateDay, localDay, minuteCities } from './weatherOdds.ts';
import { pickValue, weatherValue, type screenWeather } from './pickQuality.ts';

type Screen = ReturnType<typeof screenWeather>;
type Comparison = {
  market: Market; city: string; date: string; label: string; today: boolean;
  model: number; midpoint: number; minuteTemp: boolean;
};
export type WeatherLine = Comparison & (
  | { kind: 'pick'; side: 'YES' | 'NO'; chance: number; net: number; ask: number }
  | { kind: 'watch'; difference: number }
);
// Side-specific one-contract EV. A PASS can still show both signed estimates.
// These values are informational and never set row.pick or select an order side.
export function weatherEstimate(p: number, bid: number, ask: number, noAsk: number) {
  if (![p,bid,ask,noAsk].every(Number.isFinite) || !(p >= 0 && p <= 1 && bid > 0 && bid < ask && ask < 1 &&
        Math.abs(noAsk+bid-1) < 1e-8)) return null;
  const midpoint = Number(((bid+ask)/2).toFixed(10));
  const yes = pickValue(p,ask), no = pickValue(1-p,noAsk);
  if (!yes || !no) return null;
  // Lean the side the model expects to win. A cheaper longshot can show a
  // larger after-cost gap and still lose most of the time.
  const lean = yes.chance > 0.5 ? 'YES' as const : 'NO' as const;
  const best = lean === 'YES' ? yes : no;
  const pass = ask-bid > .03000001 ? 'The bid–ask spread exceeds 3¢.'
    : (lean === 'YES' ? midpoint <= .1 : midpoint >= .9) ? 'This side goes against a market favorite priced at 90% or higher.'
    : best.chance <= 0.5 ? 'The model does not favor this side.'
    : best.net <= 0 ? 'Neither side has a positive estimated edge after costs.'
    : best.net < .03 ? 'The best estimated edge is below the 3¢ minimum after costs.' : null;
  return {lean, chance:best.chance, ask:lean === 'YES' ? ask : noAsk, cost:best.cost, net:best.net,
    yes:{...yes,ask},no:{...no,ask:noAsk},pass};
}

export function weatherGap(p: number, bid: number, ask: number, noAsk: number) {
  const value = weatherEstimate(p,bid,ask,noAsk);
  if (!value || value.pass) return null;
  const {lean,chance,ask:price,cost,net} = value;
  return {lean,chance,ask:price,cost,net};
}

export type WeatherEstimate = NonNullable<ReturnType<typeof weatherEstimate>>;
type WeatherResearch = {estimate?: WeatherEstimate; hold?: string; source?: 'MinuteTemp' | 'NWS' | 'Day-ahead'};

export function minuteHistoryCount(data:Screen) {
  const count = data.model.minute_adjusted_models ?? 0;
  return minuteCities.some(key=>key===data.city.key) && Number.isInteger(count) && count > 0 &&
    count <= (data.model.forecast?.models ?? 0) ? count : 0;
}

// Entry comparisons and settlement estimates require the same verified
// weather event. Only an entry comparison also requires a tradable book.
function weatherSource(ticker:string, data:Screen, now:number, partition: 'clear' | 'conflict' = 'clear'): Pick<WeatherResearch,'source'|'hold'> {
  const city = cityForTicker(ticker), day = city && climateDay(ticker,city);
  if (!city || !day || data.validation?.status !== 'research_only') return {};
  if (data.terms_verified === false || data.partition !== partition || data.contracts.length !== 6 ||
      data.city.key !== city.key || data.city.station !== city.station || data.event !== localDay(city,day.start).event ||
      Date.parse(data.climate_day.start) !== day.start || Date.parse(data.climate_day.end) !== day.end ||
      !data.contracts.every(c => Date.parse(c.close_time || '') === day.end - 60000))
    return {hold:data.terms_hold || 'Waiting for six matching brackets, settlement terms and closing times.'};
  const today = now >= day.start && now < day.end;
  if (now < day.start && (data.model.running_high || data.model.readings || data.model.current))
    return {hold:'Waiting for a forecast for the correct station day.'};
  const source = data.model.readings === 'minuteTemp' ? 'MinuteTemp' : today ? 'NWS' : 'Day-ahead';
  if (source === 'MinuteTemp') {
    const board = data.minute_board, current = data.model.current;
    if (!today || !minuteCities.some(key => key === city.key) || !board || !Number.isFinite(board.high_f) ||
        current?.source !== 'minuteTemp' || board.high_f < current.f ||
        !(Date.parse(current.time) <= now && Date.parse(data.quotes_fetched_at) <= now) ||
        !Array.isArray(board.markets) || board.markets.length !== 6 ||
        !data.contracts.every(c => board.markets.some(m => m?.ticker === c.ticker && m.event_ticker === data.event)))
      return {hold:data.minute_hold || 'Waiting for a verified MinuteTemp high, station and contract match.'};
  } else if (!data.terms_verified || (today && (data.model.readings !== 'NWS' || data.model.current?.source !== 'NWS'))) {
    return {hold:'The station or settlement terms could not be confirmed.'};
  }
  return {source};
}

// For the separate, conditional scan history only. A disputed probability
// stays out of the live table, totals, HOLD/SELL cues and purchase screens.
export function disputedDayAhead(ticker:string, data:Screen, now:number) {
  const row = data.contracts.find(c => c.ticker === ticker);
  if (!row || !('scenarioYes' in row) || typeof row.scenarioYes !== 'number' || minuteHistoryCount(data) === 0 ||
      weatherSource(ticker,data,now,'conflict').source !== 'Day-ahead') return null;
  return row.scenarioYes;
}

export function heldWeather(ticker:string, data:Screen, now=Date.now()) {
  const row = data.contracts.find(c=>c.ticker===ticker);
  if (!row || !('heldModelYes' in row) || typeof row.heldModelYes !== 'number') return null;
  const {source} = weatherSource(ticker,data,now);
  return source ? {source, yes:row.heldModelYes} : null;
}

export function weatherResearch(ticker:string, data:Screen, now=Date.now()): WeatherResearch {
  const row = data.contracts.find(c=>c.ticker===ticker);
  if (!row || data.validation?.status !== 'research_only') return {};
  if (!('researchUsable' in row && row.researchUsable) || row.conflict || data.partition === 'conflict' ||
      data.model.minute_high_conflict || data.model.public_high_conflict)
    return {hold:'holdReason' in row && typeof row.holdReason === 'string' ? row.holdReason : 'Weather or quote checks failed.'};
  const evidence = weatherSource(ticker,data,now);
  if (!evidence.source) return evidence;
  const estimate = weatherEstimate(row.model_yes!,row.yes_bid!,row.yes_ask!,row.no_ask!);
  return estimate ? {estimate,source:evidence.source} : {hold:'Waiting for a consistent two-sided quote.'};
}

export type GapRow = NonNullable<ReturnType<typeof weatherGap>> & {
  ticker: string; label: string; quoted: string; observed?: string;
  evidence: { high: number; forecast: number; publicYes?: number; market: Market }
          | { date:string; forecast:number; adjusted:number; publicYes?:number; market:Market }
          | { holdsYes: number; method: 'Multi-model' | 'NWS hybrid' };
};

export function topGaps(rows: GapRow[]) {
  const seen = new Set<string>();
  return [...rows].sort((a,b) => b.chance - a.chance || b.net - a.net || a.ticker.localeCompare(b.ticker))
    .filter(row => {
      if (seen.has(row.ticker)) return false;
      seen.add(row.ticker);
      return true;
    }).slice(0,5);
}

export type WeatherStatus = 'waiting' | 'missing' | 'conflict' | 'checked';
export type WeatherItem = { status: WeatherStatus; rank: number; line?: WeatherLine; gap?: GapRow; forecastGap?: GapRow; held?: string };

// Work only from the screened row for this exact market. Never promote a
// difference into a pick or assign a trade side to a research comparison.
export function weatherItem(market: Market, data?: Screen | null, loading = false, now = Date.now()): WeatherItem | null {
  const city = cityForTicker(market.ticker);
  if (!city || !['active','open'].includes(market.status) || !(Date.parse(market.close_time || '') > now)) return null;
  const missing = { status: loading ? 'waiting' : 'missing', rank: 0 } as const;
  const row = data?.contracts.find(c => c.ticker === market.ticker);
  if (!data || !row || !('researchUsable' in row && row.researchUsable) || row.model_yes == null || row.market_yes == null ||
      row.gap == null || row.yes_ask == null || row.no_ask == null || row.yes_bid == null) return missing;
  const day = climateDay(market.ticker, city);
  if (!day || city.key !== data.city.key || (market.event_ticker && market.event_ticker !== data.event)) return missing;
  if (row.conflict || data.partition === 'conflict' || data.model.minute_high_conflict || data.model.public_high_conflict) {
    const date = new Date(day.date+'T12:00:00Z').toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
    return {status:'conflict', rank:1, held:city.name.split(' (')[0]+' '+date};
  }
  const summary = {market, city:city.key, date:day.date, label:row.label, model:row.model_yes, midpoint:row.market_yes,
    today:now >= day.start && now < day.end, minuteTemp:data.model.readings === 'minuteTemp'};
  const value = weatherValue(row);
  if (value && row.pick && !('holdReason' in row && row.holdReason) && data.validation?.status === 'validated') {
    return {status:'checked', rank:6 + value.net, line:{...summary,kind:'pick',side:row.pick,chance:value.chance,
      net:value.net,ask:row.pick==='YES'?row.yes_ask:row.no_ask}};
  }
  // Usable estimates always precede missing books, even while a model is being tested.
  const ordinary = {status:'checked', rank:2 + Math.min(row.model_yes,row.market_yes)} as const;
  if (Date.parse(market.close_time || '') !== day.end - 60000) return ordinary;
  const {estimate} = weatherResearch(market.ticker,data,now);
  if (!estimate || estimate.pass) return ordinary;
  const {lean,chance,ask,cost,net} = estimate;
  const gap = {lean,chance,ask,cost,net};
  const rank = (summary.today ? 4 : 3) + gap.net;
  const line = {...summary,kind:'watch' as const,difference:gap.net};
  // Tomorrow has no observed high. Its separate forecast can use the
  // station's measured historical errors, never today's observed maximum.
  if (now < day.start && day.start - now <= 86400000 && Date.parse(data.quotes_fetched_at) <= now) {
    const forecast = data.model.forecast!;
    const adjusted = minuteHistoryCount(data);
    return {status:'checked',rank,line,forecastGap:{...gap,ticker:market.ticker,label:row.label,
      quoted:data.quotes_fetched_at,evidence:{market,date:day.date,forecast:forecast.mu,adjusted,
        publicYes:adjusted ? row.without_minutetemp_yes : undefined}}};
  }
  if (!summary.minuteTemp) return {status:'checked',rank,line};
  const board = data.minute_board!, current = data.model.current!, fc = data.model.forecast!;
  return {status:'checked',rank,line,gap:{...gap,ticker:market.ticker,label:row.label,
    quoted:data.quotes_fetched_at,observed:current.time,evidence:{market,high:board.high_f,
      forecast:fc.mu,publicYes:row.without_minutetemp_yes}}};
}

export type WeatherWindow = 'live' | 'ahead';

export function temperatureLeaders(items:WeatherItem[]) {
  return {
    live:topGaps(items.flatMap(item=>item.gap ? [item.gap] : [])),
    ahead:topGaps(items.flatMap(item=>item.forecastGap ? [item.forecastGap] : [])),
  };
}

// Keep public station comparisons separate from both ranked boards.
export function weatherLeaders(items: WeatherItem[]) {
  const lines = items.flatMap(i => i.line && !i.forecastGap ? [i.line] : []);
  const picks = lines.filter(l => l.kind === 'pick').sort((a,b) => b.net - a.net);
  const watch = lines.filter(l => l.kind === 'watch').filter(l => !l.minuteTemp).sort((a,b) =>
    Number(b.today) - Number(a.today) || b.difference - a.difference || a.market.ticker.localeCompare(b.market.ticker));
  const cities = new Set(picks.map(l => l.city));
  const unique = watch.filter(l => {
    if (cities.has(l.city)) return false;
    cities.add(l.city);
    return true;
  });
  return { picks, watch:unique.slice(0,3) };
}
