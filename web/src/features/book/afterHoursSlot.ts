import type { AfterHoursSession } from "../../api/generated/AfterHoursSession";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { kstDay, kstIsoDateOf } from "../../lib/kst";
import { secondOfKstDay, type TradingHoursByDate, tradingHoursForDay } from "../../lib/marketSession";
import { type AfterHoursState } from "./bookModel";
import { type AfterHoursTotals, afterHoursClockSession, afterHoursCloseRanges } from "./sessionWindows";

export interface AfterHoursSlot {
  readonly session: AfterHoursSession;
  readonly day: number;
}

export interface ShownAfterHours {
  readonly slot: AfterHoursSlot;
  readonly live: boolean;
}

export interface TradingCalendar {
  readonly closedDays: readonly string[];
  readonly openOverrides: readonly string[];
  readonly tradingHours?: TradingHoursByDate;
  readonly closedToday: boolean | undefined;
}

const LOOKBACK_DAYS = 21;

export const AFTER_HOURS_SESSION_LABEL: Readonly<Record<AfterHoursSession, string>> = {
  pre: "장전 시간외",
  post: "장후 시간외",
};

export const slotDate = (slot: AfterHoursSlot): string => kstIsoDateOf(slot.day).replaceAll("-", "");

export function slotOfTime(time: UnixSeconds, tradingHours?: TradingHoursByDate): AfterHoursSlot | null {
  const day = kstDay(time);
  const session = afterHoursClockSession(time, tradingHoursForDay(day, tradingHours));
  return session === null ? null : { session, day };
}

export const sameSlot = (a: AfterHoursSlot, b: AfterHoursSlot): boolean => a.session === b.session && a.day === b.day;

function isWeekendDay(day: number): boolean {
  const weekday = new Date(day * 86_400_000).getUTCDay();
  return weekday === 0 || weekday === 6;
}

export function isTradingDay(day: number, today: number, calendar: TradingCalendar): boolean {
  if (day === today && calendar.closedToday !== undefined) return !calendar.closedToday;
  const date = kstIsoDateOf(day).replaceAll("-", "");
  if (calendar.openOverrides.includes(date)) return true;
  if (calendar.closedDays.includes(date)) return false;
  return !isWeekendDay(day);
}

export function previousTradingDay(today: number, calendar: TradingCalendar): number {
  for (let day = today - 1; day >= today - LOOKBACK_DAYS; day--) {
    if (isTradingDay(day, today, calendar)) return day;
  }
  return today - 1;
}

export function shownAfterHours(now: UnixSeconds, calendar: TradingCalendar): ShownAfterHours {
  const today = kstDay(now);
  if (isTradingDay(today, today, calendar)) {
    const second = secondOfKstDay(now);
    const { pre, post } = afterHoursCloseRanges(tradingHoursForDay(today, calendar.tradingHours));
    if (second >= post.from) return { slot: { session: "post", day: today }, live: second < post.until };
    if (second >= pre.from) return { slot: { session: "pre", day: today }, live: second < pre.until };
  }
  return { slot: { session: "post", day: previousTradingDay(today, calendar) }, live: false };
}

export interface AfterHoursCandidates {
  readonly feed: AfterHoursState | null;
  readonly stored: AfterHoursTotals | null;
  readonly served: AfterHoursTotals | null;
}

function within(slot: AfterHoursSlot, totals: AfterHoursTotals | null, tradingHours?: TradingHoursByDate): AfterHoursTotals | null {
  if (totals === null) return null;
  const own = slotOfTime(totals.t, tradingHours);
  return own !== null && sameSlot(own, slot) ? totals : null;
}

export function afterHoursValue(
  shown: ShownAfterHours,
  candidates: AfterHoursCandidates,
  tradingHours?: TradingHoursByDate,
): AfterHoursTotals | null {
  const { slot, live } = shown;
  const received = [
    candidates.feed?.source === "live" ? within(slot, candidates.feed.totals, tradingHours) : null,
    within(slot, candidates.stored, tradingHours),
    within(slot, candidates.served, tradingHours),
  ];
  let latest: AfterHoursTotals | null = null;
  for (const totals of received) {
    if (totals !== null && (latest === null || totals.t > latest.t)) latest = totals;
  }
  if (latest !== null || !live || candidates.feed?.source !== "snapshot") return latest;
  return within(slot, candidates.feed.totals, tradingHours);
}
