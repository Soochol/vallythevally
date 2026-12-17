export interface StrengthPoint {
  readonly second: number;
  readonly value: number;
}

export const MAX_STRENGTH_POINTS = 600;

const keepEveryOtherFromNewest = (trend: readonly StrengthPoint[]): StrengthPoint[] =>
  trend.filter((_, index) => (trend.length - 1 - index) % 2 === 0);

function withinLimit(trend: readonly StrengthPoint[]): readonly StrengthPoint[] {
  let kept = trend;
  while (kept.length > MAX_STRENGTH_POINTS) kept = keepEveryOtherFromNewest(kept);
  return kept;
}

export function appendStrengths(trend: readonly StrengthPoint[], added: readonly StrengthPoint[]): readonly StrengthPoint[] {
  if (added.length === 0) return trend;
  const next = [...trend];
  for (const point of added) {
    while (next.length > 0 && next[next.length - 1]!.second >= point.second) next.pop();
    next.push(point);
  }
  return withinLimit(next);
}

export function replaceStrengthRange(trend: readonly StrengthPoint[], chronological: readonly StrengthPoint[]): readonly StrengthPoint[] {
  const incoming = appendStrengths([], chronological);
  if (incoming.length === 0) return trend;
  const from = incoming[0]!.second;
  const to = incoming[incoming.length - 1]!.second;
  return withinLimit([...trend.filter((point) => point.second < from), ...incoming, ...trend.filter((point) => point.second > to)]);
}

export function prependStrengths(earlier: readonly StrengthPoint[], trend: readonly StrengthPoint[]): readonly StrengthPoint[] {
  const first = trend[0];
  if (first === undefined) return earlier;
  return [...earlier.filter((point) => point.second < first.second), ...trend];
}
