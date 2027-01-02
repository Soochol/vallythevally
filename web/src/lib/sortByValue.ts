export function sortByValue<T>(
  rows: readonly T[],
  direction: "asc" | "desc",
  valueOf: (row: T) => number | string | null,
): readonly T[] {
  const factor = direction === "asc" ? 1 : -1;
  return rows
    .map((row) => ({ row, value: valueOf(row) }))
    .sort((a, b) => {
      if (a.value === null || b.value === null) return (a.value === null ? 1 : 0) - (b.value === null ? 1 : 0);
      if (typeof a.value === "string" || typeof b.value === "string") {
        return String(a.value).localeCompare(String(b.value), "ko-KR") * factor;
      }
      return (a.value - b.value) * factor;
    })
    .map((entry) => entry.row);
}
