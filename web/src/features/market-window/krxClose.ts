import type { Bar } from "../../api/generated/Bar";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { receivedFrom } from "../../api/received";
import { kstDayStartOf } from "../../lib/kst";
import { CLOSE_BAR_WAIT_END_SECOND, CLOSE_MINUTE_END_SECOND, FIRST_SESSION_SECOND, REGULAR_CLOSE_SECOND, REGULAR_OPEN_SECOND } from "../../lib/marketSession";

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

export function summaryBehindTradingDay(summaryKstDay: number, todayKstDay: number, now: UnixSeconds): boolean {
  return summaryKstDay < todayKstDay && isWeekday(todayKstDay) && receivedFrom(now, todayKstDay, FIRST_SESSION_SECOND);
}
