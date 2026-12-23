import type { Market } from './types';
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
// Display-only direction. Never turn this into an order side or a validated pick.
export function weatherGap(p: number, bid: number, ask: number, noAsk: number) {
  if (![p,bid,ask,noAsk].every(Number.isFinite) || !(p >= 0 && p <= 1 && bid > 0 && bid < ask && ask < 1 && ask-bid <= .03000001 &&
        Math.abs(noAsk+bid-1) < 1e-8)) return null;
  const midpoint = Number(((bid+ask)/2).toFixed(10));
  const yes = midpoint > .1 ? pickValue(p,ask) : null;
  const no = midpoint < .9 ? pickValue(1-p,noAsk) : null;
  const lean = (yes?.net ?? -1) >= (no?.net ?? -1) ? 'YES' as const : 'NO' as const;
  const best = lean === 'YES' ? yes : no;
  if (!best || best.net < .03) return null;
  return {lean, chance:best.chance, ask:lean === 'YES' ? ask : noAsk, cost:best.cost, net:best.net};
}

export type GapRow = NonNullable<ReturnType<typeof weatherGap>> & {
  ticker: string; label: string; quoted: string; observed: string;
  evidence: { high: number; forecast: number; publicYes?: number; market: Market }
          | { holdsYes: number; method: 'Multi-model' | 'NWS hybrid' };
};

export function topGaps(rows: GapRow[]) {
  const seen = new Set<string>();
  return [...rows].sort((a,b) => b.net - a.net || a.ticker.localeCompare(b.ticker))
    .filter(row => {
      if (seen.has(row.ticker)) return false;
      seen.add(row.ticker);
      return true;
    }).slice(0,5);
}

export type WeatherStatus = 'waiting' | 'missing' | 'conflict' | 'checked';
export type WeatherItem = { status: WeatherStatus; rank: number; line?: WeatherLine; gap?: GapRow; held?: string };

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
  if (data.validation?.status !== 'research_only' || data.partition !== 'clear' ||
      data.contracts.length !== 6 || data.city.station !== city.station ||
      Date.parse(market.close_time) !== day.end - 60000 ||
      Date.parse(data.climate_day.start) !== day.start || Date.parse(data.climate_day.end) !== day.end ||
      !data.contracts.every(c => Date.parse(c.close_time || '') === Date.parse(market.close_time || '')) ||
      row.yes_ask - row.yes_bid > 0.03000001) return ordinary;
  const gap = weatherGap(row.model_yes, row.yes_bid, row.yes_ask, row.no_ask);
  if (!gap) return ordinary;
  const rank = (summary.today ? 4 : 3) + gap.net;
  const line = {...summary,kind:'watch' as const,difference:gap.net};
  if (!summary.minuteTemp) return {status:'checked',rank,line};
  const board = data.minute_board, current = data.model.current, fc = data.model.forecast;
  if (!summary.today || !minuteCities.some(key => key === city.key) || localDay(city,now).event !== data.event ||
      !board || !Number.isFinite(board.high_f) || !fc || current?.source !== 'minuteTemp' ||
      board.high_f < current.f || Date.parse(current.time) > now || Date.parse(data.quotes_fetched_at) > now ||
      !Array.isArray(board.markets) || board.markets.length !== 6 ||
      !data.contracts.every(c => board.markets.some(m => m?.ticker === c.ticker && m.event_ticker === data.event))) return ordinary;
  return {status:'checked',rank,line,gap:{...gap,ticker:market.ticker,label:row.label,
    quoted:data.quotes_fetched_at,observed:current.time,evidence:{market,high:board.high_f,
      forecast:fc.mu,publicYes:row.without_minutetemp_yes}}};
}

// Keep the original one-per-city watchlist for public forecasts only.
export function weatherLeaders(items: WeatherItem[]) {
  const lines = items.flatMap(i => i.line ? [i.line] : []);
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
