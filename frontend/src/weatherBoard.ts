import type { Market } from './types';
import { cityForTicker, climateDay } from './weatherOdds.ts';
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
export type WeatherStatus = 'waiting' | 'missing' | 'conflict' | 'checked';
export type WeatherItem = { status: WeatherStatus; rank: number; line?: WeatherLine; held?: string };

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
  if (row.conflict || data.partition === 'conflict' || data.model.minute_high_conflict) {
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
  // Compare both asks with the existing one-contract buffers. Do not highlight
  // a model betting against a nearly certain market or a tiny theoretical gap.
  const yes = row.market_yes > .1 ? pickValue(row.model_yes, row.yes_ask) : null;
  const no = row.market_yes < .9 ? pickValue(1-row.model_yes, row.no_ask) : null;
  const difference = Math.max(yes?.net ?? -1, no?.net ?? -1);
  if (difference < .03) return ordinary;
  return {status:'checked',rank:(summary.today ? 4 : 3) + difference, line:{...summary,kind:'watch',difference}};
}

// Do not count two mutually exclusive brackets as separate research leads.
export function weatherLeaders(items: WeatherItem[]) {
  const lines = items.flatMap(i => i.line ? [i.line] : []);
  const picks = lines.filter(l => l.kind === 'pick').sort((a,b) => b.net - a.net);
  const watch = lines.filter(l => l.kind === 'watch').sort((a,b) =>
    Number(b.today) - Number(a.today) || b.difference - a.difference || a.market.ticker.localeCompare(b.market.ticker));
  const cities = new Set(picks.map(l => l.city));
  const unique = watch.filter(l => {
    if (cities.has(l.city)) return false;
    cities.add(l.city);
    return true;
  });
  return { picks, watch:unique.slice(0,3) };
}
