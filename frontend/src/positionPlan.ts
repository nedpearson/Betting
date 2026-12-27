import { scenarioRange, type ScenarioRow } from './portfolioScenarios.ts';
import { protectedTrim, priceReduction } from './reductionPlan.ts';
import { positionOffset, type PositionOffset } from './positionOffset.ts';
import type { ExitBook } from './weatherExit.ts';

export type PlanMode = 'protect' | 'value' | 'exit';
export type PlanInput = {
  position: ScenarioRow['position'] & { closeTime?: Date | null };
  closed: boolean; resting: boolean; book?: ExitBook | null;
  settlement?: { chance: number; expected: number | null } | null;
};
type Sale = Extract<PositionOffset, {type:'offer'}>;
export type Step = { action: 'SELL' | 'HOLD' | 'WAIT' | 'CLOSED'; reason:string; sale?:Sale; target?:number };
const wait = (reason:string): Step => ({ action:'WAIT', reason });
const hold = (reason:string): Step => ({ action:'HOLD', reason });
const eventOf = (h: PlanInput) =>
  /^(KXHIGH[A-Z]+-\d{2}[A-Z]{3}\d{2})-(?:B-?\d{1,3}\.5|T-?\d{1,3})$/.exec(h.position.ticker)?.[1];

function partition(h:PlanInput, now:number) {
  const b = h.book, group = b?.group;
  if (!group || !eventOf(h) || group.event !== eventOf(h) || b.ticker !== h.position.ticker ||
      !Array.isArray(group.outcomes) || group.outcomes.length !== 6 ||
      !group.outcomes.includes(h.position.ticker) || h.closed ||
      !(Date.parse(b.close_time) > now) || (h.position.closeTime && h.position.closeTime.getTime() !== Date.parse(b.close_time)) ||
      !(now - Date.parse(b.fetched_at) < 25000 && Date.parse(b.fetched_at) <= now + 5000)) return;
  return group;
}

// Only the visible levels whose marginal value beats holding are candidates.
// Recheck the exact slice including fee rounding before displaying any size.
function valueStep(h: PlanInput, available: Sale, now:number): Step {
  const chance = h.settlement?.chance;
  if (!Number.isFinite(h.settlement?.expected) || !Number.isFinite(chance) || !(chance >= 0 && chance <= 1))
    return wait('No current, undisputed forecast for a value comparison.');
  const b = h.book!;
  let size = 0;
  for (const [price, count] of h.position.side === 'Yes' ? b.yes : b.no) {
    if (price - b.feeRate * price * (1 - price) <= chance + 1e-12) break;
    size += Math.round(count * 100);
    if (size >= Math.round(available.quantity * 100)) break;
  }
  const target = Math.min(size / 100, available.quantity);
  const sale = target && priceReduction(h.position, b, now, target, h.closed, h.resting);
  if (!sale || sale.type === 'blocked' || sale.proceeds <= sale.quantity * chance + 1e-10)
    return hold('No available bid beats the modeled payout after fees.');
  return {action:'SELL', sale, target, reason:'These bids beat the modeled payout after fees.'};
}

export function positionPlan(input: PlanInput[], now: number, mode:PlanMode = 'protect') {
  const families = new Map<string,number[]>();
  input.forEach((h,i) => {
    const key = eventOf(h) ?? h.position.ticker;
    const members = families.get(key) ?? [];
    members.push(i);
    families.set(key, members);
  });
  const groups = input.map(h => partition(h, now));
  const scenarios: ScenarioRow[] = input.map(({position,closed}) => ({position,closed}));
  const steps: Step[] = [];
  let boundsOnly = input.some(h => !eventOf(h));
  for (const members of families.values()) {
    const multiple = members.length > 1;
    // No credit for linked positions unless every held sibling agrees.
    const linked = multiple && members.every(i => !!groups[i]);
    if (linked) for (const i of members) scenarios[i].group = groups[i];
    if (multiple && !linked) boundsOnly = true;
    const balanced = linked && mode === 'protect' && members.every(i => input[i].position.side === 'No');
    const trims = balanced ? protectedTrim(members.map(i => input[i].position.contracts)) : [];
    const order = members.some(i => input[i].resting);
    for (const [index,i] of members.entries()) {
      const h = input[i], {position:p,book,closed} = h;
      if (closed) { steps[i] = {action:'CLOSED',reason:'No exit. Both settlement outcomes are included.'}; continue; }
      if (order) { steps[i] = wait('Verify open orders and remaining size for this event.'); continue; }
      if (multiple && !linked && mode !== 'exit') {
        steps[i] = wait('Waiting for matching bracket data for this city and date.'); continue;
      }
      if (balanced && !trims[index]) {
        steps[i] = hold('Keep the matched NO contracts. Only one bracket can win.'); continue;
      }
      const target = balanced ? trims[index] : p.contracts;
      const sale = priceReduction(p, book, now, target, closed, h.resting);
      if (sale.type === 'blocked') { steps[i] = wait(sale.reason); continue; }
      if (balanced || mode === 'exit') {
        steps[i] = {action:'SELL', sale, target, reason: balanced
          ? 'Trim the excess NO contracts. The minimum payout from the remaining positions stays intact.'
          : 'Exit preview using the available bids, independent of the forecast.'};
      } else if (multiple && mode === 'protect') {
        steps[i] = wait('Mixed sides in one event. Compare the value plan before changing coverage.');
      } else steps[i] = valueStep(h, sale, now);
    }
  }
  const before = scenarioRange(scenarios,now);
  if (!before) return null;
  const withFills = scenarios.map((row,i) => ({ ...row, sale:steps[i].sale }));
  const after = scenarioRange(withFills,now);
  if (!after || (mode === 'protect' && after.worst < before.worst)) return null;

  // A limit protects the marginal price, not the quoted average. Reprice the
  // same quantities as one fill per limit, including fees and balance rounding.
  let limitRows: typeof withFills | undefined;
  for (const [i, { sale }] of withFills.entries()) {
    if (!sale) continue;
    const { position, book, closed, resting } = input[i];
    const side = sale.side === 'YES' ? 'yes' : 'no';
    if (!book?.[side]?.length) return null;
    if (book[side][0][0] === sale.sellLimit) continue;
    const atLimit = positionOffset(position, {
      ...book, [side]: [[sale.sellLimit, sale.quantity]],
    }, now, closed, resting);
    if (atLimit.type !== 'offer' || atLimit.quantity !== sale.quantity) return null;
    limitRows ??= [...withFills];
    limitRows[i] = { ...withFills[i], sale: atLimit };
  }
  const atLimits = limitRows ? scenarioRange(limitRows,now) : after;
  if (!atLimits || (mode === 'protect' && atLimits.worst < before.worst)) return null;
  return {before, after, atLimits, steps, boundsOnly};
}
