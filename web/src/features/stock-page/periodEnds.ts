import type { KstDate } from "../../api/generated/KstDate";
import type { PriceRangeId } from "./stockPageModel";

export type PeriodUnit = "month" | "quarter" | "year";

export const UNIT_NAMES: Readonly<Record<PeriodUnit, string>> = { month: "월", quarter: "분기", year: "연도" };

export const unitOf = (range: PriceRangeId): PeriodUnit => (range === "5y" ? "year" : range === "2y" || range === "3y" ? "quarter" : "month");

export function periodKey(date: KstDate, unit: PeriodUnit): string {
  if (unit === "year") return date.slice(0, 4);
  const month = Number(date.slice(5, 7));
  return unit === "quarter" ? `${date.slice(2, 4)}.${Math.ceil(month / 3)}Q` : `${date.slice(2, 4)}.${date.slice(5, 7)}`;
}

export function periodEnds(dates: readonly KstDate[], unit: PeriodUnit): readonly number[] {
  return dates.flatMap((date, index) => {
    const next = dates[index + 1];
    return next === undefined || periodKey(next, unit) !== periodKey(date, unit) ? [index] : [];
  });
}
