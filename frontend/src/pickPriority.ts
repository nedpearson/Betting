import type { Market } from './types';

type PickRow = {
  m: Market;
  value: { net: number; conservativeNet?: number } | null;
};

// Order already-qualified rows only. Never add a bonus to expected return.
// Anchor each band to its strongest remaining edge. Comparing pairs with
// a tolerance directly would let a sequence of near-ties invert the order.
export function prioritizePicks<T extends PickRow>(ordered: T[], now: number): T[] {
  const scored: {row: T; edge: number; quick: boolean}[] = [];
  const rest: T[] = [];
  for (const row of ordered) {
    const edge = row.value?.conservativeNet;
    if (edge === undefined || !Number.isFinite(edge) || edge <= 0) {
      rest.push(row);
      continue;
    }
    const start = Date.parse(row.m.open_time || ''), end = Date.parse(row.m.close_time || '');
    const quick = edge >= 0.03 - 1e-8 && end - start === 900000 && start <= now && end - now > 30000;
    scored.push({row, edge, quick});
  }
  scored.sort((a, b) => b.edge - a.edge);
  const result: T[] = [];
  for (let i = 0; i < scored.length;) {
    const best = scored[i].edge;
    const normal: T[] = [];
    while (i < scored.length && best - scored[i].edge <= 0.01 + 1e-8) {
      const {row, quick} = scored[i++];
      (quick ? result : normal).push(row);
    }
    result.push(...normal);
  }
  return [...result, ...rest];
}
