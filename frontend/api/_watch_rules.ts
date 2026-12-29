import type { WatchSignal } from './_watch_calc.js';
import { exitInput } from './_exit_review.mjs';
import { EXIT_QUOTE_TTL_MS, exitAlertQuote } from '../src/exitAlertQuote.ts';

type State = { side: string; action: WatchSignal['action']; depth: number; plan?: WatchSignal['plan'] };
type Snapshot = { holdings: {ticker:string; side:string}[]; signals: WatchSignal[] };
type Notice = WatchSignal & {kind:'SELL'|'TRIM'|'EXIT'|'FULL'|'REVIEW'; reviewGroupSize?:number};

const eventOf = (ticker:string) => ticker.split('-',2).join('-');
const batchLimit = 12;

// The simulator uses the full comparison. Published signals may still show
// executable depth and sale proceeds, never a research-only direction or plan.
function publishable(s: WatchSignal): WatchSignal {
  if (s.modelValidated === true) return s;
  const { plan, trim, ...quote } = s;
  return { ...quote, modelValidated:false, action:null, win:null, hold:null,
    reason:'Liquidity only. No validated weather model for this position.' };
}

export function changes(before: Record<string, State>, snapshot: Snapshot, now: number) {
  const previous: Record<string,State> = {};
  const notices: Notice[] = [], signals: WatchSignal[] = [];
  const changed = new Set<string>();
  const byTicker = new Map(snapshot.signals.map(s => [s.ticker,publishable(s)]));
  // Compare actual holdings, never the subset with fresh quotes. Losing a
  // sibling can replace MATCH_NO with VALUE even when the survivor stays HOLD.
  const held = new Set(snapshot.holdings.map(h => h.ticker));
  const removed = new Set(Object.keys(before).filter(t => !held.has(t)).map(eventOf));
  for (const {ticker,side} of snapshot.holdings) {
    const old = before[ticker]?.side === side.toUpperCase() ? before[ticker] : null;
    const plan = removed.has(eventOf(ticker)) ? undefined : old?.plan;
    const s = byTicker.get(ticker);
    // Preserve a last known HOLD across a feed outage or resting order.
    if (!s || s.side !== side.toUpperCase() || !(s.closes > now && s.at <= now && now - s.at < EXIT_QUOTE_TTL_MS)) {
      if (old) previous[ticker] = { ...old, plan };
      continue;
    }
    signals.push(s);
    const depth = s.quantity <= 0 ? 0 : s.contracts === s.quantity ? 2 : 1;
    // A full-sale comparison without a verified plan cannot consume a pending
    // HOLD transition while an order, sibling or depth check is incomplete.
    const action = old?.action ?? (s.action === 'HOLD' ? 'HOLD' : null);
    previous[ticker] = s.modelValidated ? {side:s.side, action, depth, plan}
      : {side:s.side, action:null, depth};
    if (!depth || !(s.quantity <= s.contracts && s.limit > 0 && s.avg + 1e-9 >= s.limit && s.avg < 1)) continue;
    if (s.plan && s.plan !== plan) changed.add(eventOf(ticker));
    const kind = exitAlertQuote(s,now)?.kind;
    if (s.plan && depth === 2 && (s.action === 'HOLD' || s.plan === 'HOLD')) previous[ticker].action = 'HOLD';
    if (kind === 'SELL' || kind === 'TRIM') {
      previous[ticker].action = 'SELL';
      if (old?.action === 'HOLD') notices.push({...s,kind});
    } else if (kind && depth > (old?.depth ?? 0)) {
      notices.push({...s,kind});
    }
  }
  // One capped batch for a new decision or the first eligible plan. Include
  // all held siblings so the model can recognize exclusive NO brackets.
  // A price tick or a transient outage must not consume another slot.
  const covered = new Map(notices.map(n => [n.ticker,n]));
  for (const n of notices) if (n.plan) changed.add(eventOf(n.ticker));
  for (const event of changed) {
    const members = signals.filter(s => eventOf(s.ticker) === event);
    if (members.length !== snapshot.holdings.filter(h => eventOf(h.ticker) === event).length ||
        members.some(s => !s.plan || s.quantity !== s.contracts || s.quantity <= 0 || s.netBid == null ||
          !exitInput({positions:[{ticker:s.ticker,side:s.side,win:s.win,netBid:s.netBid}]}))) continue;
    for (const s of members) {
      previous[s.ticker].plan = s.plan;
      const alert = covered.get(s.ticker);
      if (alert) alert.reviewGroupSize = members.length;
      else notices.push({...s,kind:'REVIEW',reviewGroupSize:members.length});
    }
  }
  // Keep every push even if its group doesn't fit. Never queue extra scans.
  const selected = new Set(reviewRows(notices));
  return { previous, notices:notices.filter(n => n.kind !== 'REVIEW' || selected.has(n)),
    signals, positions:snapshot.holdings.length };
}

export function reviewRows(events: Notice[]) {
  // Recheck after persistence too. A sibling may expire before the save.
  // A partial group could otherwise be interpreted as a standalone holding.
  const groups = new Map<string,Notice[]>();
  for (const n of events) {
    if (typeof n?.ticker !== 'string') continue;
    const key = n.plan ? eventOf(n.ticker) : n.ticker;
    const group = groups.get(key) ?? [];
    group.push(n);
    groups.set(key,group);
  }
  const rows: Notice[] = [];
  for (const group of groups.values()) {
    if (rows.length + group.length > batchLimit ||
        group.some(n => n.modelValidated !== true || n.kind === 'EXIT' || n.kind === 'FULL') ||
        group.some(n => n.plan && n.reviewGroupSize !== group.length) ||
        !exitInput(reviewBody(group))) continue;
    rows.push(...group);
  }
  return rows;
}

export function reviewBody(events: Notice[]) {
  return {positions:events.map(({ticker,side,win,netBid}) => ({ticker,side,win,netBid}))};
}
