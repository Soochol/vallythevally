import type { KstDate } from "../api/generated/KstDate";
import { type BarInterval, barInterval } from "./crosshairSync";

export interface KstDateParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly dow: number;
}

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

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseKstDate(date: KstDate): KstDateParts | null {
  const match = DATE_PATTERN.exec(date);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const utc = new Date(Date.UTC(year, month - 1, day));
  if (utc.getUTCFullYear() !== year || utc.getUTCMonth() + 1 !== month || utc.getUTCDate() !== day) return null;
  return { year, month, day, dow: utc.getUTCDay() };
}

export function formatKstDate(year: number, month: number, day: number): KstDate {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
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

export function dayInterval(date: KstDate): BarInterval {
  return barInterval(Date.parse(`${date}T00:00:00+09:00`) / 1000, "D");
}

export function calendarMonthGrid(year: number, month: number, today: KstDate, selected: KstDate | null): JumpCalendarMonth {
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
      disabled: reason !== null,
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
