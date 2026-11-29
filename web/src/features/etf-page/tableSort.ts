export interface SortState {
  key: string;
  descending: boolean;
}

export type SortValue = number | string | null | undefined;

export type SortAccessors<T> = Readonly<Record<string, (row: T) => SortValue>>;

export function nextSort(current: SortState | null, key: string): SortState {
  if (current !== null && current.key === key) {
    return { key, descending: !current.descending };
  }
  return { key, descending: true };
}

function isMissing(value: SortValue): value is null | undefined {
  return value === null || value === undefined || (typeof value === "number" && !Number.isFinite(value));
}

function compareValues(a: number | string, b: number | string): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b), "ko");
}

export function sortRows<T>(
  rows: readonly T[],
  state: SortState | null,
  accessors: SortAccessors<T>,
): T[] {
  if (state === null) return [...rows];
  const accessor = accessors[state.key];
  if (accessor === undefined) return [...rows];
  const direction = state.descending ? -1 : 1;
  return rows
    .map((row, index) => ({ row, index, value: accessor(row) }))
    .toSorted((a, b) => {
      const av = a.value;
      const bv = b.value;
      const aMissing = isMissing(av);
      const bMissing = isMissing(bv);
      if (aMissing && bMissing) return a.index - b.index;
      if (aMissing) return 1;
      if (bMissing) return -1;
      const diff = compareValues(av, bv);
      if (diff !== 0) return diff * direction;
      return a.index - b.index;
    })
    .map((entry) => entry.row);
}
