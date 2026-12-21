import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { Venue } from "../../api/generated/Venue";
import { kstDay, kstDayStartOf, kstIsoDateOf } from "../../lib/kst";
import {
  CLOSING_BOOK_CLEAR_SECOND,
  DEFAULT_TRADING_HOURS,
  FIRST_SESSION_SECOND,
  formatClockMinute,
  LAST_SESSION_SECOND,
  secondOfKstDay,
  sessionSchedule,
  type TradingHours,
  tradingHoursForDay,
} from "../../lib/marketSession";
import { isTradingDay, previousTradingDay, type TradingCalendar } from "./afterHoursSlot";

export type ClosingCut = "regular" | "nxt";

export interface ClosingSession {
  readonly cut: ClosingCut;
  readonly day: number;
  readonly ongoing: boolean;
  readonly waitsForAuction: boolean;
  readonly openingAt: UnixSeconds;
  readonly completeFrom: UnixSeconds;
  readonly closeAt: UnixSeconds;
}

export const WEEKDAY_CALENDAR: TradingCalendar = { closedDays: [], openOverrides: [], closedToday: undefined };

const MINUTE_SECONDS = 60;

export const closingCutOf = (venue: Venue, nxtEnabled: boolean): ClosingCut => (nxtEnabled && venue !== "krx" ? "nxt" : "regular");

const closeSecondOf = (cut: ClosingCut, hours: TradingHours): number => (cut === "nxt" ? LAST_SESSION_SECOND : sessionSchedule(hours).regularClose);

export function closingDayOf(now: UnixSeconds, calendar: TradingCalendar): number {
  const today = kstDay(now);
  return isTradingDay(today, today, calendar) && secondOfKstDay(now) >= CLOSING_BOOK_CLEAR_SECOND ? today : previousTradingDay(today, calendar);
}

export function closingSessionOf(now: UnixSeconds, calendar: TradingCalendar, venue: Venue, nxtEnabled: boolean): ClosingSession {
  const cut = closingCutOf(venue, nxtEnabled);
  const day = closingDayOf(now, calendar);
  const hours = tradingHoursForDay(day, calendar.tradingHours);
  const dayStart = kstDayStartOf(day);
  const closeAt = dayStart + closeSecondOf(cut, hours);
  return {
    cut,
    day,
    ongoing: day === kstDay(now),
    waitsForAuction: !nxtEnabled,
    openingAt: dayStart + (nxtEnabled ? FIRST_SESSION_SECOND : sessionSchedule(hours).openingAuctionReady),
    completeFrom: cut === "nxt" ? closeAt - MINUTE_SECONDS : closeAt,
    closeAt,
  };
}

export const isWithinClosingBook = (depthAt: UnixSeconds, cut: ClosingCut, hours: TradingHours = DEFAULT_TRADING_HOURS): boolean =>
  secondOfKstDay(depthAt) < closeSecondOf(cut, hours) + MINUTE_SECONDS;

export function closingBookNote(depthAt: UnixSeconds | undefined, now: UnixSeconds, session: ClosingSession): string | null {
  if (depthAt === undefined || kstDay(depthAt) !== session.day || now < session.closeAt) return null;
  const closing = depthAt < session.closeAt + MINUTE_SECONDS;
  if (session.ongoing) return closing ? `${clockOf(session.closeAt)} 마감 호가` : null;
  const date = kstIsoDateOf(session.day).slice("YYYY-".length).replace("-", "/");
  return closing ? `${date} ${clockOf(session.closeAt)} 마감 호가` : `${date} ${clockOf(depthAt)} 호가`;
}

const clockOf = (time: UnixSeconds): string => formatClockMinute(Math.floor(secondOfKstDay(time) / MINUTE_SECONDS));
