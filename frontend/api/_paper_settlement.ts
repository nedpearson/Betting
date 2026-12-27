// Public settlement evidence only. An unresolved or inconsistent result stays pending.
import { cityForTicker, climateDay, localDay } from '../src/weatherOdds.ts';

const marketUrl = 'https://external-api.kalshi.com/trade-api/v2/markets/';
const dailyHigh = /^(KXHIGH[A-Z]+-\d{2}[A-Z]{3}\d{2})-(B-?(?:0|[1-9]\d{0,2})\.5|T(?:0|-?[1-9]\d{0,2}))$/;

function timestamp(value: unknown) {
  if (typeof value !== 'string' ||
      !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return NaN;
  const date = value.slice(0,10), midnight = Date.parse(date);
  return Number.isFinite(midnight) && new Date(midnight).toISOString().startsWith(date) ? Date.parse(value) : NaN;
}

function dollars(value: unknown, expected: number) {
  return value === expected || (typeof value === 'string' && /^[01](?:\.0{1,4})?$/.test(value) && Number(value) === expected);
}

export async function paperSettlement(ticker:string, now:number): Promise<'YES'|'NO'|null> {
  const match = typeof ticker === 'string' && dailyHigh.exec(ticker);
  const city = match && cityForTicker(ticker);
  const day = city && climateDay(ticker,city);
  if (!match || !city || !day || !Number.isFinite(now) || now < day.end) return null;
  const plan = localDay(city,day.start);
  if (plan.event !== match[1]) return null; // Reject rolled dates such as Feb 30.
  try {
    const response = await fetch(marketUrl + ticker, {
      method:'GET', credentials:'omit', cache:'no-store', redirect:'error', signal:AbortSignal.timeout(2000),
    });
    if (!response.ok) return null;
    const data = await response.json(), m = data?.market;
    if (data?.error || m?.ticker !== ticker || m.event_ticker !== plan.event ||
        (m.series_ticker != null && m.series_ticker !== city.series) ||
        m.status !== 'finalized' || m.market_type !== 'binary' || !dollars(m.notional_value_dollars,1) ||
        (m.notional_value != null && m.notional_value !== 100) ||
        timestamp(m.close_time) !== day.end - 60000) return null;
    const settled = timestamp(m.settlement_ts);
    if (!(settled >= day.end && settled <= now) || typeof m.expiration_value !== 'string' ||
        !/^-?\d{1,3}(?:\.0+)?$/.test(m.expiration_value)) return null;

    // Match the same CLI station, climate date and strike conventions as the
    // live weather ladder. Never resolve a contract from the temperature alone.
    const high = Number(m.expiration_value), strike = match[2], threshold = Number(strike.slice(1));
    const {floor_strike:lo, cap_strike:hi, strike_type:type} = m;
    let phrase: string, yes: boolean;
    if (strike[0] === 'B' && type === 'between' && lo === threshold - .5 && hi === threshold + .5) {
      phrase = 'between '+lo+'-'+hi;
      yes = high >= lo && high <= hi;
    } else if (strike[0] === 'T' && type === 'less' && lo == null && hi === threshold) {
      phrase = 'less than '+hi;
      yes = high < hi;
    } else if (strike[0] === 'T' && type === 'greater' && hi == null && lo === threshold) {
      phrase = 'greater than '+lo;
      yes = high > lo;
    } else return null;
    const terms = '(CLI'+city.station.slice(1)+') for '+plan.dateLabel+', is '+phrase+
      '° fahrenheit according to The Weather Company, then the market resolves to Yes.';
    if (typeof m.rules_primary !== 'string' || !m.rules_primary.startsWith('If the maximum temperature recorded at ') ||
        !m.rules_primary.endsWith(terms) || m.result !== (yes ? 'yes' : 'no') ||
        !dollars(m.settlement_value_dollars,Number(yes)) ||
        (m.settlement_value != null && m.settlement_value !== Number(yes)*100)) return null;
    return yes ? 'YES' : 'NO';
  } catch {
    return null;
  }
}
