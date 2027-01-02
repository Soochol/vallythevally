import type { CompanyFiguresPage } from "../../api/generated/CompanyFiguresPage";
import type { KstDate } from "../../api/generated/KstDate";
import type { RestatedFigure } from "../../api/generated/RestatedFigure";

interface Told {
  readonly year: number;
  readonly quarter: number | null;
  readonly value: number;
  readonly isRestated?: boolean;
}

type RestatedMetric = Extract<RestatedFigure["metric"], "revenue" | "operating_income">;

export function restated<T extends Told>(series: readonly T[], metric: RestatedMetric, figures: CompanyFiguresPage | undefined, until: KstDate | null = null): readonly T[] {
  const later = figures?.restated.filter((one) => one.metric === metric && (until === null || one.disclosedAt <= until)) ?? [];
  if (later.length === 0) return series;
  return series.flatMap((point) => {
    const found = later.find(({ year, quarter }) => year === point.year && quarter === point.quarter);
    if (found === undefined) return [point];
    return found.value === null ? [] : [{ ...point, value: found.value, isRestated: true }];
  });
}

export function yearEarlier<T extends Told>(series: readonly T[], point: Told): T | null {
  const before = series.find(({ year, quarter }) => year === point.year - 1 && quarter === point.quarter);
  return before === undefined || (point.isRestated === true && before.isRestated !== true) ? null : before;
}
