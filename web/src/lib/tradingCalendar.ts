import type { KstDate } from "../api/generated/KstDate";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import { DAY_SECONDS, kstDay, kstDayOfIsoDate, kstDayStartOf, kstIsoDateOf } from "./kst";
import { clockSec, FIRST_SESSION_SECOND, isTradingHoursKst, secondOfKstDay, type TradingHoursByDate } from "./marketSession";

export interface TradingCalendar {
  readonly closedDays: readonly string[];
  readonly openOverrides: readonly string[];
  readonly tradingHours?: TradingHoursByDate;
}

export const WEEKDAY_CALENDAR: TradingCalendar = { closedDays: [], openOverrides: [] };

const LONGEST_CLOSED_RUN_DAYS = 21;
const FUTURES_NIGHT_POLL_START_SEC = clockSec(18, 0);
const FUTURES_NIGHT_POLL_END_SEC = clockSec(6, 5);

const calendarDateOf = (day: number): string => kstIsoDateOf(day).replaceAll("-", "");

function isWeekendDay(day: number): boolean {
  const weekday = new Date(day * DAY_SECONDS * 1000).getUTCDay();
  return weekday === 0 || weekday === 6;
}

export function calendarWithToday(calendar: TradingCalendar, now: UnixSeconds, closedToday: boolean | undefined): TradingCalendar {
  if (closedToday === undefined) return calendar;
  const today = calendarDateOf(kstDay(now));
  if (!closedToday) return { ...calendar, openOverrides: [...calendar.openOverrides, today] };
  return { ...calendar, closedDays: [...calendar.closedDays, today], openOverrides: calendar.openOverrides.filter((date) => date !== today) };
}

export function isTradingDay(day: number, calendar: TradingCalendar): boolean {
  const date = calendarDateOf(day);
  if (calendar.openOverrides.includes(date)) return true;
  if (calendar.closedDays.includes(date)) return false;
  return !isWeekendDay(day);
}

export const isTradingDate = (date: KstDate, calendar: TradingCalendar): boolean => isTradingDay(kstDayOfIsoDate(date), calendar);

function nearestTradingDay(day: number, step: -1 | 1, calendar: TradingCalendar): number {
  for (let away = 1; away <= LONGEST_CLOSED_RUN_DAYS; away += 1) {
    if (isTradingDay(day + step * away, calendar)) return day + step * away;
  }
  return day + step;
}

export const previousTradingDay = (day: number, calendar: TradingCalendar): number => nearestTradingDay(day, -1, calendar);

export const nextTradingDay = (day: number, calendar: TradingCalendar): number => nearestTradingDay(day, 1, calendar);

export function tradingDaysBetween(from: KstDate, to: KstDate, calendar: TradingCalendar): number {
  const last = kstDayOfIsoDate(to);
  let count = 0;
  for (let day = kstDayOfIsoDate(from) + 1; day <= last; day += 1) if (isTradingDay(day, calendar)) count += 1;
  return count;
}

export const isTradingNow = (now: UnixSeconds, calendar: TradingCalendar): boolean => isTradingHoursKst(now) && isTradingDay(kstDay(now), calendar);

export function nextSessionStart(now: UnixSeconds, calendar: TradingCalendar): UnixSeconds {
  const today = kstDay(now);
  const opensToday = isTradingDay(today, calendar) && secondOfKstDay(now) < FIRST_SESSION_SECOND;
  return kstDayStartOf(opensToday ? today : nextTradingDay(today, calendar)) + FIRST_SESSION_SECOND;
}

export function lastSessionDayAt(receivedAt: UnixSeconds, calendar: TradingCalendar): KstDate {
  const receivedDay = kstDay(receivedAt);
  const startedDay = secondOfKstDay(receivedAt) < FIRST_SESSION_SECOND ? receivedDay - 1 : receivedDay;
  return kstIsoDateOf(isTradingDay(startedDay, calendar) ? startedDay : previousTradingDay(startedDay, calendar));
}

export function isFuturesNightOpenForStartDate(startDate: KstDate, calendar: TradingCalendar): boolean {
  const start = kstDayOfIsoDate(startDate);
  return isTradingDay(start, calendar) && isTradingDay(start + 1, calendar);
}

export function isFuturesNightPollWindowKst(now: UnixSeconds, calendar: TradingCalendar): boolean {
  const second = secondOfKstDay(now);
  if (second >= FUTURES_NIGHT_POLL_START_SEC) return isFuturesNightOpenForStartDate(kstIsoDateOf(kstDay(now)), calendar);
  return second <= FUTURES_NIGHT_POLL_END_SEC && isFuturesNightOpenForStartDate(kstIsoDateOf(kstDay(now) - 1), calendar);
}
