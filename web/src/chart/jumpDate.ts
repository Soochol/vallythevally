import type { KstDate } from "../api/generated/KstDate";
import { addKstDays } from "../lib/kst";
import { formatKstDate, parseKstDate, shiftCalendarMonths, type KstDateParts } from "../lib/kstDate";
import { type BarInterval, barInterval } from "./crosshairSync";

export { formatKstDate, parseKstDate, type KstDateParts };

export interface JumpCalendarDay {
  readonly date: KstDate;
  readonly day: number;
  readonly disabled: boolean;
  readonly reason: "weekend" | "future" | null;
  readonly isToday: boolean;
  readonly isSelected: boolean;
}

export interface JumpCalendarMonth {
  readonly year: number;
  readonly month: number;
  readonly cells: readonly (JumpCalendarDay | null)[];
}

export function stepTradingWeekday(date: KstDate, dir: -1 | 1): KstDate {
  const parts = parseKstDate(date);
  if (!parts) return date;
  const cursor = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  do {
    cursor.setUTCDate(cursor.getUTCDate() + dir);
  } while (cursor.getUTCDay() === 0 || cursor.getUTCDay() === 6);
  return formatKstDate(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, cursor.getUTCDate());
}

const YEAR_EDGE_HOLIDAY_DAYS = 10;

export function reachesIntradayYear(oldest: KstDate, today: KstDate): boolean {
  return oldest <= addKstDays(shiftCalendarMonths(today, -12), YEAR_EDGE_HOLIDAY_DAYS);
}

export function dayInterval(date: KstDate): BarInterval {
  return barInterval(Date.parse(`${date}T00:00:00+09:00`) / 1000, "D");
}

export function calendarMonthGrid(
  year: number,
  month: number,
  today: KstDate,
  selected: KstDate | null,
  options?: { readonly allowWeekends?: boolean },
): JumpCalendarMonth {
  const allowWeekends = options?.allowWeekends === true;
  const firstDow = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const cells: (JumpCalendarDay | null)[] = [];
  for (let i = 0; i < firstDow; i++) cells.push(null);
  for (let day = 1; day <= daysInMonth; day++) {
    const date = formatKstDate(year, month, day);
    const dow = (firstDow + day - 1) % 7;
    const isWeekend = dow === 0 || dow === 6;
    const isFuture = date > today;
    const reason = isFuture ? "future" : isWeekend ? "weekend" : null;
    cells.push({
      date,
      day,
      disabled: allowWeekends ? isFuture : reason !== null,
      reason,
      isToday: date === today,
      isSelected: selected !== null && date === selected,
    });
  }
  while (cells.length % 7 !== 0) cells.push(null);
  return { year, month, cells };
}

export function shiftCalendarMonth(year: number, month: number, delta: -1 | 1): { readonly year: number; readonly month: number } {
  const nextMonth = month + delta;
  if (nextMonth < 1) return { year: year - 1, month: 12 };
  if (nextMonth > 12) return { year: year + 1, month: 1 };
  return { year, month: nextMonth };
}

export function canStepNextMonth(year: number, month: number, today: KstDate): boolean {
  const todayParts = parseKstDate(today);
  if (!todayParts) return false;
  const next = shiftCalendarMonth(year, month, 1);
  return next.year < todayParts.year || (next.year === todayParts.year && next.month <= todayParts.month);
}

export function canStepPrevMonth(year: number, month: number, minDate: KstDate | null): boolean {
  if (minDate === null) return true;
  const minParts = parseKstDate(minDate);
  if (!minParts) return true;
  const prev = shiftCalendarMonth(year, month, -1);
  return prev.year > minParts.year || (prev.year === minParts.year && prev.month >= minParts.month);
}
