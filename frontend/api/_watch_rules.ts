import type { WatchSignal } from './_watch_calc.js';
import { exitInput } from './_exit_review.mjs';

type State = { side: string; action: WatchSignal['action']; depth: number };
type Snapshot = { holdings: {ticker:string; side:string}[]; signals: WatchSignal[] };
type Notice = WatchSignal & {kind:'SELL'|'EXIT'|'FULL'};

export function changes(before: Record<string, State>, snapshot: Snapshot, now: number) {
  const previous: Record<string,State> = {};
  const notices: Notice[] = [], signals: WatchSignal[] = [];
  const byTicker = new Map(snapshot.signals.map(s => [s.ticker,s]));
  for (const {ticker,side} of snapshot.holdings) {
    const old = before[ticker]?.side === side.toUpperCase() ? before[ticker] : null;
    const s = byTicker.get(ticker);
    // Preserve a last known HOLD across a feed outage or resting order.
    if (!s || s.side !== side.toUpperCase() || !(s.closes > now && s.at <= now && now - s.at < 25000)) {
      if (old) previous[ticker] = old;
      continue;
    }
    signals.push(s);
    const depth = s.quantity <= 0 ? 0 : s.contracts === s.quantity ? 2 : 1;
    previous[ticker] = { side:s.side, action:s.action ?? old?.action ?? null, depth };
    if (!depth || !(s.quantity <= s.contracts && s.limit > 0 && s.avg + 1e-9 >= s.limit && s.avg < 1)) continue;
    if (s.action === 'SELL' && depth === 2 && old?.action === 'HOLD') {
      notices.push({...s,kind:'SELL'});
    } else if (ticker === 'KXHIGHNY-26DEC26-B46.5' && s.side === 'NO' && depth > (old?.depth ?? 0)) {
      notices.push({...s,kind:depth === 2 ? 'FULL' : 'EXIT'});
    }
  }
  return { previous, notices, signals, positions:snapshot.holdings.length };
}

export function reviewRows(events: Notice[]) {
  return events.filter(({ticker,side,win,netBid}) =>
    exitInput({positions:[{ticker,side,win,netBid}]})).slice(0,12);
}

export function reviewBody(events: Notice[]) {
  return {positions:events.map(({ticker,side,win,netBid}) => ({ticker,side,win,netBid}))};
}
