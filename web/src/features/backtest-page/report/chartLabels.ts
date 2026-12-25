import type { LineKey, Span } from "../curves";
import { signedPercentText } from "./wording";

const GAP = 0.13;

export interface EndLabel {
  key: LineKey;
  name: string;
  text: string;
  dir: "up" | "down" | undefined;
  at: number;
}

interface Series {
  key: LineKey;
  name: string;
  values: ReadonlyArray<number | null>;
}

export const gainText = (value: number) => (Math.abs(value - 100) < 0.05 ? "처음" : signedPercentText((value - 100) / 100));

export function endLabels(series: ReadonlyArray<Series>, heightOf: (value: number) => number): EndLabel[] {
  const labels = series
    .flatMap(({ key, name, values }): EndLabel[] => {
      const last = values.findLast((value) => value !== null);
      if (last === null || last === undefined) return [];
      const gain = Number((last - 100).toFixed(1));
      return [{ key, name, text: gain === 0 ? "0%" : signedPercentText(gain / 100), dir: gain > 0 ? "up" : gain < 0 ? "down" : undefined, at: heightOf(last) }];
    })
    .sort((a, b) => a.at - b.at);
  for (let index = 1; index < labels.length; index += 1) labels[index]!.at = Math.max(labels[index]!.at, labels[index - 1]!.at + GAP);
  let floor = 1;
  for (let index = labels.length - 1; index >= 0; index -= 1) {
    labels[index]!.at = Math.min(labels[index]!.at, floor);
    floor = labels[index]!.at - GAP;
  }
  return labels;
}

export function holdoutFrom(dates: ReadonlyArray<string>, day: string | null, { from, to }: Span): number | null {
  if (day === null || to <= from) return null;
  const first = dates.findIndex((date) => date.slice(0, 10) >= day);
  if (first < 0 || first > to) return null;
  return Math.max(0, first - from) / (to - from);
}

export function axisDate(date: string, fallback: string): string {
  if (date.length > 10 || fallback.length > 5) return fallback;
  const month = date.slice(5, 7);
  return month === "01" ? `${date.slice(0, 4)}년` : `${Number(month)}월`;
}
