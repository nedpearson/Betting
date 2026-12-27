import type { WatchSignal } from './_watch_calc.js';
import { exitInput } from './_exit_review.mjs';

type State = { side: string; action: WatchSignal['action']; depth: number; plan?: WatchSignal['plan'] };
type Snapshot = { holdings: {ticker:string; side:string}[]; signals: WatchSignal[] };
type Notice = WatchSignal & {kind:'SELL'|'EXIT'|'FULL'|'REVIEW'};

const eventOf = (ticker:string) => ticker.split('-',2).join('-');

export function changes(before: Record<string, State>, snapshot: Snapshot, now: number) {
  const previous: Record<string,State> = {};
  const notices: Notice[] = [], signals: WatchSignal[] = [];
  const changed = new Set<string>();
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
    previous[ticker] = { side:s.side, action:s.action ?? old?.action ?? null, depth, plan:old?.plan };
    if (!depth || !(s.quantity <= s.contracts && s.limit > 0 && s.avg + 1e-9 >= s.limit && s.avg < 1)) continue;
    if (s.plan && s.plan !== old?.plan) changed.add(eventOf(ticker));
    if (s.action === 'SELL' && depth === 2 && old?.action === 'HOLD') {
      notices.push({...s,kind:'SELL'});
    } else if (ticker === 'KXHIGHNY-26DEC26-B46.5' && s.side === 'NO' && depth > (old?.depth ?? 0)) {
      notices.push({...s,kind:depth === 2 ? 'FULL' : 'EXIT'});
    }
  }
  // One capped batch for a new decision or the first eligible plan. Include
  // all held siblings so the model can recognize exclusive NO brackets.
  // A price tick or a transient outage must not consume another slot.
  const covered = new Set(notices.map(n => n.ticker));
  for (const n of notices) if (n.plan) changed.add(eventOf(n.ticker));
  for (const event of changed) {
    const members = signals.filter(s => eventOf(s.ticker) === event);
    if (members.length !== snapshot.holdings.filter(h => eventOf(h.ticker) === event).length ||
        members.some(s => !s.plan || s.quantity !== s.contracts || s.quantity <= 0 || s.netBid == null ||
          !exitInput({positions:[{ticker:s.ticker,side:s.side,win:s.win,netBid:s.netBid}]}))) continue;
    const extra = members.filter(s => !covered.has(s.ticker));
    if (notices.length + extra.length > 12) continue;
    for (const s of members) previous[s.ticker].plan = s.plan;
    for (const s of extra) notices.push({...s,kind:'REVIEW'});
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
