import type { Bar } from "../../api/generated/Bar";
import type { Period } from "../../api/generated/Period";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { DAY_SECONDS, kstDay, kstDayStartOf } from "../../lib/kst";
import { type TradingHoursByDate, tradingHoursForTime, secondOfKstDay } from "../../lib/marketSession";
import { minutePeriodMinutes } from "../../lib/symbol";
import { isRegularHoursBar } from "../../lib/time";

const CALENDAR_PERIODS = ["D", "W", "M", "Q", "Y"] as const;
export type CalendarPeriod = (typeof CALENDAR_PERIODS)[number];
export type FramePeriod = `1${CalendarPeriod}`;

export const framePeriodOf = (code: FramePeriod): CalendarPeriod => code.slice(1) as CalendarPeriod;

const MONTHS_IN: Record<"M" | "Q" | "Y", number> = { M: 1, Q: 3, Y: 12 };

export function periodSpan(period: CalendarPeriod, day: number): [first: number, next: number] {
  if (period === "D") return [day, day + 1];
  if (period === "W") {
    const monday = day - ((day + 3) % 7);
    return [monday, monday + 7];
  }
  const date = new Date(day * DAY_SECONDS * 1000);
  const months = MONTHS_IN[period];
  const month = date.getUTCMonth() - (date.getUTCMonth() % months);
  const firstOf = (offset: number) => Date.UTC(date.getUTCFullYear(), month + offset) / (DAY_SECONDS * 1000);
  return [firstOf(0), firstOf(months)];
}

const calendarPeriodOf = (period: Period): CalendarPeriod | null => CALENDAR_PERIODS.find((one) => one === period) ?? null;

export function lastBaseDay(base: Period, t: UnixSeconds): number {
  const period = calendarPeriodOf(base);
  if (period === null || period === "D") return kstDay(t);
  const [first, next] = periodSpan(period, kstDay(t));
  return period === "W" ? first + 4 : next - 1;
}

export function isLongerThan(code: FramePeriod, base: Period): boolean {
  const own = calendarPeriodOf(base);
  return own === null || CALENDAR_PERIODS.indexOf(own) < CALENDAR_PERIODS.indexOf(framePeriodOf(code));
}

export function completeFrameBars(bars: readonly Bar[], code: FramePeriod, today: number): Bar[] {
  const period = framePeriodOf(code);
  const [current] = periodSpan(period, today);
  return bars.filter((bar) => periodSpan(period, kstDay(bar.t))[0] < current);
}

export function frameBoundary(code: FramePeriod, base: Period, lastBarT: UnixSeconds, today: number): string {
  const period = framePeriodOf(code);
  return `${periodSpan(period, lastBaseDay(base, lastBarT))[0]}:${periodSpan(period, today)[0]}`;
}

export function barWindow(base: Period, t: UnixSeconds): [from: UnixSeconds, to: UnixSeconds] {
  const period = calendarPeriodOf(base);
  if (period === null) return [t, t + minutePeriodMinutes(base)! * 60];
  const [first, next] = periodSpan(period, kstDay(t));
  return [kstDayStartOf(first), kstDayStartOf(next)];
}

export function viCountColumn(bars: readonly Bar[], base: Period, triggers: readonly UnixSeconds[], knownDays: ReadonlySet<number>): Float64Array {
  const sorted = [...triggers].sort((a, b) => a - b);
  const days = [...knownDays].sort((a, b) => a - b);
  let trigger = 0;
  let day = 0;
  return Float64Array.from(bars, (bar) => {
    const [from, to] = barWindow(base, bar.t);
    while (trigger < sorted.length && sorted[trigger]! < from) trigger++;
    let count = 0;
    while (trigger + count < sorted.length && sorted[trigger + count]! < to) count++;
    while (day < days.length && days[day]! < kstDay(from)) day++;
    const known = day < days.length && days[day]! < kstDay(from) + Math.ceil((to - from) / DAY_SECONDS);
    return known || count > 0 ? count : Number.NaN;
  });
}

export function sessionColumn(bars: readonly Bar[], period: Period, byDate?: TradingHoursByDate): Float64Array {
  const minutes = minutePeriodMinutes(period);
  return Float64Array.from(bars, (bar) => {
    if (minutes === null) return Number.NaN;
    const hours = tradingHoursForTime(bar.t, byDate);
    if (isRegularHoursBar(bar.t, minutes, hours)) return 1;
    return secondOfKstDay(bar.t) < hours.openMinute * 60 ? 0 : 2;
  });
}

export function alignedCloses(bars: readonly Bar[], other: readonly Bar[]): Float64Array {
  let at = 0;
  return Float64Array.from(bars, (bar) => {
    while (at < other.length && other[at]!.t < bar.t) at++;
    return other[at]?.t === bar.t ? other[at]!.c : Number.NaN;
  });
}
