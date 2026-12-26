import type { KstDate } from "../api/generated/KstDate";

export interface KstDateParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly dow: number;
}

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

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

export function shiftCalendarMonths(day: KstDate, deltaMonths: number): KstDate {
  const parts = parseKstDate(day);
  if (!parts) return day;
  const totalMonths = parts.year * 12 + (parts.month - 1) + deltaMonths;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = ((totalMonths % 12) + 12) % 12 + 1;
  const maxDay = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate();
  return formatKstDate(targetYear, targetMonth, Math.min(parts.day, maxDay));
}

export function shiftDays(day: KstDate, deltaDays: number): KstDate {
  const parts = parseKstDate(day);
  if (!parts) return day;
  const shifted = new Date(Date.UTC(parts.year, parts.month - 1, parts.day) + deltaDays * DAY_MS);
  return formatKstDate(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, shifted.getUTCDate());
}
