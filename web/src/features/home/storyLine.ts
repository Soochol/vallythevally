import type { SymbolCode } from "../../api/generated/SymbolCode";
import { MINUS } from "../../lib/format";
import type { DayShape, WatchDay } from "../watch/dayLine";
import type { StoryStock } from "./themeStories";

export const DAY_FROM_MINUTE = 9 * 60;
export const REGULAR_CLOSE_MINUTE = 15 * 60 + 30;
export const EXTENDED_CLOSE_MINUTE = 20 * 60;

const LIMIT_RATE = 30;

export function rateTickLabel(rate: number): string {
  if (rate <= -LIMIT_RATE) return "하한가";
  if (rate >= LIMIT_RATE) return "상한가";
  if (rate === 0) return "0%";
  return `${rate > 0 ? "+" : MINUS}${Math.abs(rate)}%`;
}

export interface LinePoint {
  readonly minute: number;
  readonly rate: number;
}

export type StoryLine = readonly LinePoint[];

function rateAtCell(line: DayShape, minute: number, cellMinutes: number): number | null {
  const at = Math.floor((minute - line.startMinute) / cellMinutes);
  return at < 0 ? null : (line.rates[at] ?? line.rates.at(-1) ?? null);
}

export function storyLine(stocks: readonly StoryStock[], day: WatchDay, closeMinute: number, currentRate: number): StoryLine {
  const members = stocks.flatMap((stock) => {
    const line = day.lines.get(stock.code);
    return line === undefined ? [] : [{ line, weight: Math.max(stock.amountWon, 1) }];
  });
  if (members.length === 0) return [];
  const points: LinePoint[] = [];
  for (let minute = DAY_FROM_MINUTE; minute <= Math.min(day.to, closeMinute); minute += day.cellMinutes) {
    let sum = 0;
    let weight = 0;
    for (const member of members) {
      const rate = rateAtCell(member.line, minute, day.cellMinutes);
      if (rate === null) continue;
      sum += rate * member.weight;
      weight += member.weight;
    }
    if (weight > 0) points.push({ minute, rate: sum / weight });
  }
  const last = points.at(-1);
  return last === undefined ? [] : [...points.slice(0, -1), { minute: last.minute, rate: currentRate }];
}

export function storyLines(stocks: readonly StoryStock[], day: WatchDay, closeMinute: number): ReadonlyMap<SymbolCode, StoryLine> {
  return new Map(stocks.map((stock) => [stock.code, storyLine([stock], day, closeMinute, stock.rate)]));
}

export function rateAtMinute(line: StoryLine, minute: number): number | null {
  const first = line[0];
  const last = line.at(-1);
  if (first === undefined || last === undefined || minute < first.minute || minute > last.minute) return null;
  const after = line.findIndex((point) => point.minute >= minute);
  const next = line[after]!;
  const before = line[after - 1];
  if (before === undefined || next.minute === minute) return next.rate;
  return before.rate + ((next.rate - before.rate) * (minute - before.minute)) / (next.minute - before.minute);
}

const TICK_STEPS = [1, 2, 5, 10, 20] as const;
const MOST_TICK_GAPS = 4;

export function rateTicks(low: number, high: number): readonly number[] {
  const step = TICK_STEPS.find((size) => (high - low) / size <= MOST_TICK_GAPS) ?? TICK_STEPS.at(-1)!;
  const ticks: number[] = [];
  for (let tick = Math.ceil(low / step) * step; tick <= high; tick += step) ticks.push(tick === 0 ? 0 : tick);
  return ticks;
}

export const clockLabel = (minute: number): string => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
