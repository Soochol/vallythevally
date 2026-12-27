import type { Bar } from "../api/generated/Bar";
import type { Period } from "../api/generated/Period";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import { DAY_SECONDS, kstDay, kstDayStart, kstDayStartOf } from "./kst";
import { minutePeriodMinutes } from "./symbol";

const SESSION_CLOSE_SECONDS = 20 * 3_600;
const SESSION_CLOSE_GRACE_SECONDS = 10;
const MINUTE_GRACE_SECONDS = 2;

export const REST_BAR_LAG_MS = 10_000;
export const REST_BAR_CLOSE_MS = 3_000;
export const MAX_TIMER_MS = 2_147_483_647;
export const DAY_BAR_CHECK_SPREAD_MS = 30_000;

export const barCheckSpreadMs = (period: Period, minuteSpreadMs: number): number => (minutePeriodMinutes(period) === null ? DAY_BAR_CHECK_SPREAD_MS : minuteSpreadMs);

function lastWeekdayBefore(day: number): number {
  let last = day - 1;
  while ((last + 3) % 7 >= 5) last -= 1;
  return last;
}

function lastTradingDay(t: UnixSeconds, period: "M" | "Q" | "Y"): number {
  const civil = new Date(kstDay(t) * DAY_SECONDS * 1000);
  const year = civil.getUTCFullYear();
  const month = civil.getUTCMonth();
  const next = period === "Y" ? Date.UTC(year + 1, 0, 1) : Date.UTC(year, period === "M" ? month + 1 : month - (month % 3) + 3, 1);
  return lastWeekdayBefore(next / (DAY_SECONDS * 1000));
}

export function barEndsAt(t: UnixSeconds, period: Period): UnixSeconds {
  switch (period) {
    case "D":
      return kstDayStart(t) + SESSION_CLOSE_SECONDS;
    case "W":
      return kstDayStart(t) + 4 * DAY_SECONDS + SESSION_CLOSE_SECONDS;
    case "M":
    case "Q":
    case "Y":
      return kstDayStartOf(lastTradingDay(t, period)) + SESSION_CLOSE_SECONDS;
    default:
      return t + minutePeriodMinutes(period)! * 60;
  }
}

export function barClosesAt(t: UnixSeconds, period: Period): UnixSeconds {
  const end = barEndsAt(t, period);
  const atSessionClose = end - kstDayStart(end) === SESSION_CLOSE_SECONDS;
  return end + (atSessionClose ? SESSION_CLOSE_GRACE_SECONDS : MINUTE_GRACE_SECONDS);
}

export const barSettledAtMs = (t: UnixSeconds, period: Period): number => barEndsAt(t, period) * 1000 + REST_BAR_LAG_MS + REST_BAR_CLOSE_MS;

export const samePrices = (a: Bar, b: Bar): boolean => a.t === b.t && a.o === b.o && a.h === b.h && a.l === b.l && a.c === b.c && a.v === b.v;

export const sameBar = (a: Bar | null, b: Bar | null): boolean => a === b || (a !== null && b !== null && samePrices(a, b) && a.a === b.a);
