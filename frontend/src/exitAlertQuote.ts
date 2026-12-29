// The full-position model comparison and the risk plan answer different
// questions. Only publish prices for the slice the current plan actually sells.
export type AlertSignal = {
  ticker: string; side: 'YES' | 'NO'; at: number; closes: number; action: string | null;
  quantity: number; contracts: number; limit: number | null; avg: number | null;
  modelValidated?: boolean; exitFee?: number | null;
  plan?: string; trim?: { quantity:number; limit:number; avg:number; exitFee:number };
};
type Quote = {kind:'SELL'|'TRIM'|'FULL'|'EXIT'; quantity:number; limit:number; avg:number; exitFee:number};
export const EXIT_QUOTE_TTL_MS = 25_000;

const fixed = (value:number, scale:number) => Number.isFinite(value) && value > 0 &&
  Number.isSafeInteger(Math.round(value*scale)) && Math.abs(value*scale-Math.round(value*scale)) < 1e-6;
const priced = (fee:unknown, quantity:number, avg:number): fee is number =>
  typeof fee === 'number' && Number.isFinite(fee) && fee >= 0 && fee < quantity * avg;

export function exitAlertQuote(s:AlertSignal, now:number): Quote|null {
  if (!s || typeof s.ticker !== 'string' || !/^KXHIGH[A-Z]+-\d{2}[A-Z]{3}\d{2}-(B-?\d{1,3}\.5|T-?\d{1,3})$/.test(s.ticker) ||
      !['YES','NO'].includes(s.side) || !Number.isFinite(s.at) || !Number.isFinite(s.closes) ||
      !(s.at <= now && now-s.at < EXIT_QUOTE_TTL_MS && s.closes > now+1000) ||
      !fixed(s.contracts,100) || !fixed(s.quantity,100) || s.quantity > s.contracts ||
      !fixed(s.limit,10000) || !Number.isFinite(s.avg) || s.limit > s.avg+1e-9 || s.avg >= 1) return null;

  const full = s.quantity === s.contracts;
  if (full && s.modelValidated === true && s.action === 'SELL' && s.plan === 'PARTIAL') {
    const trim = s.trim;
    if (!trim || !fixed(trim.quantity,100) || trim.quantity >= s.contracts ||
        !fixed(trim.limit,10000) || trim.limit < s.limit || !Number.isFinite(trim.avg) ||
        trim.avg+1e-9 < Math.max(trim.limit,s.avg) || trim.avg >= 1 ||
        !priced(trim.exitFee,trim.quantity,trim.avg)) return null;
    return {kind:'TRIM',quantity:trim.quantity,limit:trim.limit,avg:trim.avg,exitFee:trim.exitFee};
  }
  if (!priced(s.exitFee,s.quantity,s.avg)) return null;
  if (full && s.modelValidated === true && s.action === 'SELL' && s.plan === 'FULL')
    return {kind:'SELL',quantity:s.quantity,limit:s.limit,avg:s.avg,exitFee:s.exitFee};
  if (!s.plan && s.ticker === 'KXHIGHNY-26DEC26-B46.5' && s.side === 'NO')
    return {kind:full?'FULL':'EXIT',quantity:s.quantity,limit:s.limit,avg:s.avg,exitFee:s.exitFee};
  return null;
}
