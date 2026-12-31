import type { KstDate } from "../../api/generated/KstDate";
import type { ScreenerHistoryDay } from "../../api/generated/ScreenerHistoryDay";
import type { ScreenerHistoryResult } from "../../api/generated/ScreenerHistoryResult";
import type { ScreenerHistoryRow } from "../../api/generated/ScreenerHistoryRow";
import type { ScreenerHistorySort } from "../../api/generated/ScreenerHistorySort";

export const DAY_HEAD_PX = 32;
const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"] as const;

export type PastItem =
  | { readonly kind: "day"; readonly day: KstDate; readonly count: number; readonly top: number; readonly height: number }
  | { readonly kind: "row"; readonly row: ScreenerHistoryRow; readonly top: number; readonly height: number };

export const groupsByDay = (sort: ScreenerHistorySort): boolean => sort === "day_desc" || sort === "day_asc";

export function pastDays({ days, rows }: Pick<ScreenerHistoryResult, "days" | "rows">): readonly ScreenerHistoryDay[] {
  if (days !== undefined && days.length > 0) return days;
  const counts = new Map<KstDate, number>();
  for (const { day } of rows) counts.set(day, (counts.get(day) ?? 0) + 1);
  return [...counts].sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, count]) => ({ day, count }));
}

export function pastItems(rows: readonly ScreenerHistoryRow[], days: readonly ScreenerHistoryDay[], rowHeight: number): PastItem[] {
  const counts = new Map(days.map(({ day, count }) => [day, count]));
  const items: PastItem[] = [];
  let top = 0;
  rows.forEach((row, at) => {
    if (rows[at - 1]?.day !== row.day) {
      items.push({ kind: "day", day: row.day, count: counts.get(row.day) ?? 0, top, height: DAY_HEAD_PX });
      top += DAY_HEAD_PX;
    }
    items.push({ kind: "row", row, top, height: rowHeight });
    top += rowHeight;
  });
  return items;
}

export const itemsHeight = (items: readonly PastItem[]): number => {
  const last = items.at(-1);
  return last === undefined ? 0 : last.top + last.height;
};

export function itemAt(items: readonly PastItem[], y: number): number {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    const item = items[middle]!;
    if (item.top + item.height <= y) low = middle + 1;
    else high = middle;
  }
  return low;
}

export function dayHeadFor(items: readonly PastItem[], day: KstDate): Extract<PastItem, { kind: "day" }> | null {
  let nearest: Extract<PastItem, { kind: "day" }> | null = null;
  let earliest: Extract<PastItem, { kind: "day" }> | null = null;
  for (const item of items) {
    if (item.kind !== "day") continue;
    if (item.day <= day && (nearest === null || item.day > nearest.day)) nearest = item;
    if (earliest === null || item.day < earliest.day) earliest = item;
  }
  return nearest ?? earliest;
}

export function pastDayLabel(day: KstDate, referenceYear: string): string {
  const [year, month, date] = day.split("-");
  const weekday = WEEKDAYS[new Date(`${day}T00:00:00Z`).getUTCDay()]!;
  return `${year === referenceYear ? "" : `${year}년 `}${Number(month)}월 ${Number(date)}일 (${weekday})`;
}
