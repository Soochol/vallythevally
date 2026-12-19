import type { Bar } from "../../api/generated/Bar";
import type { SymbolKrxClose } from "../../api/generated/SymbolKrxClose";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { receivedAfterGiveUp, receivedFrom, type Received } from "../../api/received";
import { kstDay as kstDayOf, kstDayStartOf, kstIsoDateOf } from "../../lib/kst";
import { DEFAULT_TRADING_HOURS, FIRST_SESSION_SECOND, secondOfKstDay, sessionSchedule, type TradingHours } from "../../lib/marketSession";

export type KrxClose = { readonly kind: "pending" } | { readonly kind: "substitute" | "final"; readonly price: number };

const PENDING: KrxClose = { kind: "pending" };

export function krxRegularClose(
  bars: readonly Bar[],
  kstDay: number,
  receivedAt: UnixSeconds,
  hours: TradingHours = DEFAULT_TRADING_HOURS,
): KrxClose {
  const dayStart = kstDayStartOf(kstDay);
  const schedule = sessionSchedule(hours);
  if (!receivedFrom(receivedAt, kstDay, schedule.closeMinuteEnd)) return PENDING;
  const closeBar = bars.find((bar) => bar.t === dayStart + schedule.regularClose);
  if (closeBar !== undefined) return { kind: "final", price: closeBar.c };
  if (!receivedFrom(receivedAt, kstDay, schedule.closeBarWaitEnd)) return PENDING;
  let last: Bar | null = null;
  for (const bar of bars) {
    if (bar.t >= dayStart + schedule.regularOpen && bar.t < dayStart + schedule.regularClose && (last === null || bar.t > last.t)) last = bar;
  }
  return last === null ? PENDING : { kind: "substitute", price: last.c };
}

const isWeekday = (kstDay: number): boolean => {
  const weekday = (kstDay + 4) % 7;
  return weekday >= 1 && weekday <= 5;
};

export function isKrxCloseAskWindow(now: UnixSeconds, hours: TradingHours = DEFAULT_TRADING_HOURS): boolean {
  const today = kstDayOf(now);
  if (!isWeekday(today)) return true;
  const second = secondOfKstDay(now);
  return second < FIRST_SESSION_SECOND || second >= sessionSchedule(hours).closeMinuteEnd;
}

export function krxCloseWindowDay(now: UnixSeconds): number {
  const today = kstDayOf(now);
  return isWeekday(today) && secondOfKstDay(now) < FIRST_SESSION_SECOND ? today - 1 : today;
}

export function krxDailyClose(
  daily: SymbolKrxClose,
  kstDay: number,
  receivedAt: UnixSeconds,
  hours: TradingHours = DEFAULT_TRADING_HOURS,
): number | null {
  if (!receivedFrom(receivedAt, kstDay, sessionSchedule(hours).closeMinuteEnd)) return null;
  if (daily.date !== kstIsoDateOf(kstDay)) return null;
  if (daily.price === null || daily.price <= 0) return null;
  return daily.price;
}

export function isDailyCloseSettled(
  received: Received<SymbolKrxClose>,
  windowDay: number,
  hours: TradingHours = DEFAULT_TRADING_HOURS,
): boolean {
  if (!isWeekday(windowDay) || receivedAfterGiveUp(received, windowDay, hours)) return true;
  return (
    receivedFrom(received.receivedAt, windowDay, sessionSchedule(hours).closeMinuteEnd) &&
    received.data.price !== null &&
    received.data.price > 0 &&
    received.data.date === kstIsoDateOf(windowDay)
  );
}

export function summaryBehindTradingDay(summaryKstDay: number, todayKstDay: number, now: UnixSeconds): boolean {
  return summaryKstDay < todayKstDay && isWeekday(todayKstDay) && receivedFrom(now, todayKstDay, FIRST_SESSION_SECOND);
}
