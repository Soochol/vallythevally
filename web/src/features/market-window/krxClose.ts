import type { Bar } from "../../api/generated/Bar";
import type { SymbolKrxClose } from "../../api/generated/SymbolKrxClose";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { receivedAfterGiveUp, receivedFrom, type Received } from "../../api/received";
import { kstDay as kstDayOf, kstDayStartOf, kstIsoDateOf } from "../../lib/kst";
import { CLOSE_BAR_WAIT_END_SECOND, CLOSE_MINUTE_END_SECOND, FIRST_SESSION_SECOND, REGULAR_CLOSE_SECOND, REGULAR_OPEN_SECOND, secondOfKstDay } from "../../lib/marketSession";

export type KrxClose = { readonly kind: "pending" } | { readonly kind: "substitute" | "final"; readonly price: number };

const PENDING: KrxClose = { kind: "pending" };

export function krxRegularClose(bars: readonly Bar[], kstDay: number, receivedAt: UnixSeconds): KrxClose {
  const dayStart = kstDayStartOf(kstDay);
  if (!receivedFrom(receivedAt, kstDay, CLOSE_MINUTE_END_SECOND)) return PENDING;
  const closeBar = bars.find((bar) => bar.t === dayStart + REGULAR_CLOSE_SECOND);
  if (closeBar !== undefined) return { kind: "final", price: closeBar.c };
  if (!receivedFrom(receivedAt, kstDay, CLOSE_BAR_WAIT_END_SECOND)) return PENDING;
  let last: Bar | null = null;
  for (const bar of bars) {
    if (bar.t >= dayStart + REGULAR_OPEN_SECOND && bar.t < dayStart + REGULAR_CLOSE_SECOND && (last === null || bar.t > last.t)) last = bar;
  }
  return last === null ? PENDING : { kind: "substitute", price: last.c };
}

const isWeekday = (kstDay: number): boolean => {
  const weekday = (kstDay + 4) % 7;
  return weekday >= 1 && weekday <= 5;
};

export function isKrxCloseAskWindow(now: UnixSeconds): boolean {
  const today = kstDayOf(now);
  if (!isWeekday(today)) return true;
  const second = secondOfKstDay(now);
  return second < FIRST_SESSION_SECOND || second >= CLOSE_MINUTE_END_SECOND;
}

export function krxCloseWindowDay(now: UnixSeconds): number {
  const today = kstDayOf(now);
  return isWeekday(today) && secondOfKstDay(now) < FIRST_SESSION_SECOND ? today - 1 : today;
}

export function krxDailyClose(daily: SymbolKrxClose, kstDay: number, receivedAt: UnixSeconds): number | null {
  if (!receivedFrom(receivedAt, kstDay, CLOSE_MINUTE_END_SECOND)) return null;
  if (daily.date !== kstIsoDateOf(kstDay)) return null;
  if (daily.price === null || daily.price <= 0) return null;
  return daily.price;
}

export function isDailyCloseSettled(received: Received<SymbolKrxClose>, windowDay: number): boolean {
  if (!isWeekday(windowDay) || receivedAfterGiveUp(received, windowDay)) return true;
  return received.data.price !== null && received.data.price > 0 && received.data.date === kstIsoDateOf(windowDay);
}

export function summaryBehindTradingDay(summaryKstDay: number, todayKstDay: number, now: UnixSeconds): boolean {
  return summaryKstDay < todayKstDay && isWeekday(todayKstDay) && receivedFrom(now, todayKstDay, FIRST_SESSION_SECOND);
}
