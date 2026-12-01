export interface PriorityFit<T> {
  readonly keepOrder: readonly T[];
  readonly fits: (kept: readonly T[]) => boolean;
  readonly minKept?: number;
}

export function fitByPriority<T>(chosen: readonly T[], { keepOrder, fits, minKept = 0 }: PriorityFit<T>): readonly T[] {
  const ordered = keepOrder.filter((column) => chosen.includes(column));
  let count = ordered.length;
  while (count > minKept && !fits(ordered.slice(0, count))) count -= 1;
  if (count === chosen.length) return chosen;
  const kept = new Set(ordered.slice(0, count));
  return chosen.filter((column) => kept.has(column));
}
