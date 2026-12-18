// Per-client display math only. The transaction in Postgres sets the rate,
// enforces the terms and records the signed change in the month’s estimate.
type Settlement = { settledAt: string; netCents: number; commissionCents: number };
export const monthKey = (iso: string) => new Date(iso).toISOString().slice(0, 7);

export function summarizeMonths(entries: readonly Settlement[]) {
  const groups = new Map<string, {netCents:number; commissionCents:number}>();
  for (const entry of entries) {
    const key = monthKey(entry.settledAt);
    const total = groups.get(key) ?? { netCents: 0, commissionCents: 0 };
    total.netCents += entry.netCents;
    total.commissionCents += entry.commissionCents;
    groups.set(key, total);
  }
  let cumulativeCents = 0;
  let peak = 0;
  return [...groups.keys()].sort().map(month => {
    const {netCents, commissionCents} = groups.get(month)!;
    const openingPeakCents = peak;
    cumulativeCents += netCents;
    peak = Math.max(peak, cumulativeCents);
    return { month, netCents, commissionCents, openingPeakCents, closingPeakCents: peak,
      cumulativeCents, lossCarryCents: peak - cumulativeCents, eligibleCents: peak - openingPeakCents };
  });
}

export function previewSettlement(entries: readonly Settlement[], statement: Omit<Settlement,'commissionCents'>, rateBps: number) {
  const period = summarizeMonths([...entries,{...statement,commissionCents:0}]).at(-1)!;
  if (period.month !== monthKey(statement.settledAt)) throw new Error('Settlement must be chronological.');
  // Round once on the month total, including exact half cents. Retain no
  // unrounded fraction when the next calendar month starts.
  const estimateCents = Number((BigInt(period.eligibleCents) * BigInt(rateBps) + 5000n) / 10000n);
  return { ...period, estimateCents, adjustmentCents: estimateCents - period.commissionCents };
}
