import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { WatchDayLine } from "../../api/generated/WatchDayLine";

export interface WatchDay {
  readonly lines: ReadonlyMap<SymbolCode, WatchDayLine>;
  readonly cellMinutes: number;
  readonly from: number;
  readonly to: number;
}

export interface DayPoint {
  readonly x: number;
  readonly rate: number;
}

export type DayShape = Pick<WatchDayLine, "startMinute" | "rates">;

export const NO_WATCH_DAY: WatchDay = { lines: new Map(), cellMinutes: 5, from: 0, to: 0 };

const ROW_BEND = 0.6;
const ROW_FULL_RATE = 30;

export function watchDayOf(lines: readonly WatchDayLine[], cellMinutes: number): WatchDay {
  const drawn = lines.filter((line) => line.rates.length > 0);
  if (drawn.length === 0) return NO_WATCH_DAY;
  return {
    lines: new Map(drawn.map((line) => [line.symbol, line])),
    cellMinutes,
    from: Math.min(...drawn.map((line) => line.startMinute)),
    to: Math.max(...drawn.map((line) => line.startMinute + line.rates.length * cellMinutes)),
  };
}

export const rowRise = (rate: number): number =>
  Math.max(-1, Math.min(1, Math.asinh(rate / ROW_BEND) / Math.asinh(ROW_FULL_RATE / ROW_BEND)));

export function dayPoints(line: DayShape, { cellMinutes, from, to }: WatchDay, liveRate: number | null): DayPoint[] {
  const span = to - from;
  if (span <= 0) return [];
  const points = line.rates.map((rate, index) => ({ x: (line.startMinute + index * cellMinutes - from) / span, rate }));
  const last = liveRate ?? line.rates.at(-1);
  if (last !== undefined) points.push({ x: 1, rate: last });
  return points;
}

export function rateAt(points: readonly DayPoint[], x: number): number | null {
  const first = points[0];
  if (first === undefined || x < first.x) return null;
  const next = points.findIndex((point) => point.x >= x);
  if (next < 0) return points.at(-1)!.rate;
  if (next === 0) return first.rate;
  const before = points[next - 1]!;
  const after = points[next]!;
  const share = after.x === before.x ? 1 : (x - before.x) / (after.x - before.x);
  return before.rate + (after.rate - before.rate) * share;
}

export function averageShape({ lines, cellMinutes, from, to }: WatchDay, codes: readonly SymbolCode[], weightOf: (code: SymbolCode) => number = () => 1): DayShape | null {
  const members = codes.flatMap((code) => {
    const line = lines.get(code);
    return line === undefined ? [] : [{ line, weight: weightOf(code) }];
  });
  const rates: number[] = [];
  let startMinute: number | null = null;
  for (let minute = from; minute < to; minute += cellMinutes) {
    let sum = 0;
    let total = 0;
    for (const { line, weight } of members) {
      const rate = line.rates[Math.floor((minute - line.startMinute) / cellMinutes)];
      if (rate === undefined) continue;
      sum += rate * weight;
      total += weight;
    }
    if (total === 0) {
      if (startMinute !== null) rates.push(rates.at(-1)!);
      continue;
    }
    startMinute ??= minute;
    rates.push(sum / total);
  }
  return startMinute === null ? null : { startMinute, rates };
}

export function smoothed(points: readonly DayPoint[], reach = 1): DayPoint[] {
  return points.map((point, index) => {
    if (index === 0 || index === points.length - 1) return point;
    const near = points.slice(Math.max(0, index - reach), index + reach + 1);
    return { x: point.x, rate: near.reduce((sum, each) => sum + each.rate, 0) / near.length };
  });
}

export function strokePath(points: readonly DayPoint[], rise: (rate: number) => number): string {
  return points.map(({ x, rate }, index) => `${index === 0 ? "M" : "L"}${(x * 100).toFixed(2)} ${(50 - rise(rate) * 46).toFixed(2)}`).join("");
}

export function fillPath(points: readonly DayPoint[], rise: (rate: number) => number): string {
  const first = points[0];
  if (first === undefined) return "";
  return `${strokePath(points, rise)}L100 50L${(first.x * 100).toFixed(2)} 50Z`;
}
