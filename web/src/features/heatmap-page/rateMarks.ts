import type { SnapshotRow } from "./arrange";

export function stillLabel(flat: number, unquoted: number): string | null {
  const parts = [flat > 0 && `보합 ${flat}`, unquoted > 0 && `시세 없음 ${unquoted}`].filter((part) => part !== false);
  return parts.length > 0 ? parts.join(" · ") : null;
}

export function widestRate(rows: readonly SnapshotRow[], floor: number): number {
  return Math.max(floor, ...rows.map((row) => Math.abs(row.changeRate ?? 0)));
}
