import { addDays } from "../../journal/historyPlan";
import type { DayRange } from "../../journal/realizedSales";
import { daysIn, isWholeMonth, isWholeYear, OLDEST_PICKABLE_DAY, pickedRangeText, steppedRange } from "./income/incomeModel";
import { defaultPeriodGrain, formatPeriodLabel, stepPeriodAnchor } from "./journalEngine";
import type { JournalPeriod, JournalPeriodGrain, JournalPickedPeriod } from "./journalTypes";

const DAILY_ROWS_MAX_DAYS = 92;

const rangeOf = (period: JournalPickedPeriod): DayRange => [period.anchor, period.end];
const asPicked = ([anchor, end]: DayRange): JournalPickedPeriod => ({ type: "range", anchor, end });

export function periodOfRange(range: DayRange, today: string): JournalPeriod {
  const [from, to] = range;
  if (from === to) return { type: "day", anchor: from };
  if (isWholeMonth(range, today)) return { type: "month", anchor: to };
  return isWholeYear(range, today) ? { type: "year", anchor: to } : asPicked(range);
}

export const unitAnchorOf = (period: JournalPeriod): string => (period.type === "range" ? period.end : period.anchor);

export function periodStepped(period: JournalPeriod, dir: -1 | 1, today: string): JournalPeriod {
  if (period.type !== "range") return { type: period.type, anchor: stepPeriodAnchor(period, dir, today) };
  const next = steppedRange(rangeOf(period), dir, OLDEST_PICKABLE_DAY, today);
  return next === null ? period : asPicked(next);
}

export function periodAtToday(period: JournalPeriod, today: string): JournalPeriod {
  if (period.type !== "range") return { type: period.type, anchor: today };
  return asPicked([addDays(today, 1 - daysIn(rangeOf(period))), today]);
}

export function nearestDay(days: readonly string[], [from, to]: DayRange): string | null {
  const gapOf = (day: string): number => (day < from ? daysIn([day, from]) : daysIn([to, day]));
  return days.reduce<string | null>((near, day) => (near === null || gapOf(day) < gapOf(near) ? day : near), null);
}

export const periodAround = (period: JournalPeriod, day: string): JournalPeriod =>
  ({ type: period.type === "range" || period.type === "all" ? "week" : period.type, anchor: day });

export function periodLabel(period: JournalPeriod, range: DayRange, today: string): string {
  return period.type === "range" ? pickedRangeText(range, OLDEST_PICKABLE_DAY, today) : formatPeriodLabel(period, range);
}

export function periodName(period: JournalPeriod, range: DayRange, today: string): string {
  const thisYear = range[0].slice(0, 4) === today.slice(0, 4);
  if (period.type === "day" && range[0] === today) return "오늘";
  if (period.type === "week" && range[0] <= today && addDays(range[0], 6) >= today) return "이번 주";
  if (period.type === "month" && thisYear) return `${Number(range[0].slice(5, 7))}월`;
  if (period.type === "all") return "전체";
  return periodLabel(period, range, today);
}

export function openingGrain(period: JournalPeriod): JournalPeriodGrain {
  if (period.type !== "range") return defaultPeriodGrain(period.type);
  return daysIn(rangeOf(period)) > DAILY_ROWS_MAX_DAYS ? "month" : "day";
}
