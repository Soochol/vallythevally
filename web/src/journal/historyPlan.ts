const DAY_MS = 86_400_000;

export const MAX_CACHED_DAYS_PER_ACCOUNT = 400;

export interface HistoryPiece {
  readonly covered: readonly [string, string];
  readonly ask: readonly [string, string] | null;
}

export function normalizeDay(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  return digits.length === 8 ? `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}` : raw;
}

export function addDays(day: string, delta: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + delta * DAY_MS).toISOString().slice(0, 10);
}

export function enumerateDays(from: string, to: string): string[] {
  if (from === "" || to === "" || from > to) return [];
  const out: string[] = [];
  for (let current = from; current <= to; current = addDays(current, 1)) {
    out.push(current);
  }
  return out;
}

export function isWeekday(day: string): boolean {
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
  return weekday !== 0 && weekday !== 6;
}

export function weekdayCount([from, to]: readonly [string, string]): number {
  return enumerateDays(from, to).filter(isWeekday).length;
}

export function contiguousUncachedRanges(days: readonly string[], cached: ReadonlySet<string>): readonly (readonly [string, string])[] {
  const ranges: (readonly [string, string])[] = [];
  let start: string | null = null;
  let prev: string | null = null;
  for (const day of days) {
    if (cached.has(day)) {
      if (start !== null && prev !== null) {
        ranges.push([start, prev]);
        start = null;
        prev = null;
      }
      continue;
    }
    if (start === null) start = day;
    prev = day;
  }
  if (start !== null && prev !== null) ranges.push([start, prev]);
  return ranges.reverse();
}

function oneWeekdayPerCall([from, to]: readonly [string, string]): readonly HistoryPiece[] {
  const pieces: HistoryPiece[] = [];
  let end = to;
  let weekday: string | null = null;
  for (let day = to; day >= from; day = addDays(day, -1)) {
    if (!isWeekday(day)) continue;
    if (weekday !== null) {
      pieces.push({ covered: [addDays(day, 1), end], ask: [weekday, weekday] });
      end = day;
    }
    weekday = day;
  }
  pieces.push({ covered: [from, end], ask: weekday === null ? null : [weekday, weekday] });
  return pieces;
}

function oneRangePerCall(range: readonly [string, string]): readonly HistoryPiece[] {
  return [{ covered: range, ask: range }];
}

export function piecesNewestFirst(range: readonly [string, string], accountRef: string): readonly HistoryPiece[] {
  return accountRef.startsWith("kis:") ? oneRangePerCall(range) : oneWeekdayPerCall(range);
}
