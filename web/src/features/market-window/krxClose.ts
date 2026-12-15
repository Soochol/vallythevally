import type { Bar } from "../../api/generated/Bar";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { kstDayStartOf } from "../../lib/kst";
import { clockSec } from "../../stores/expectedHistory";
import { receivedFrom } from "../book/received";

export type KrxClose = { readonly kind: "pending" } | { readonly kind: "substitute" | "final"; readonly price: number };

const PENDING: KrxClose = { kind: "pending" };

const REGULAR_OPEN = clockSec(9, 0);
const CLOSE_BAR = clockSec(15, 30);
const LAST_CONTINUOUS_BAR = clockSec(15, 29);
const CLOSE_BAR_READY = clockSec(15, 31);
const NO_CLOSE_TRADE_CONFIRMED = clockSec(15, 35);
const TRADING_DAY_OPENS = clockSec(8, 0);

export function krxRegularClose(bars: readonly Bar[], kstDay: number, receivedAt: UnixSeconds): KrxClose {
  const dayStart = kstDayStartOf(kstDay);
  if (!receivedFrom(receivedAt, kstDay, CLOSE_BAR_READY)) return PENDING;
  const closeBar = bars.find((bar) => bar.t === dayStart + CLOSE_BAR);
  if (closeBar !== undefined) return { kind: "final", price: closeBar.c };
  if (!receivedFrom(receivedAt, kstDay, NO_CLOSE_TRADE_CONFIRMED)) return PENDING;
  let last: Bar | null = null;
  for (const bar of bars) {
    if (bar.t >= dayStart + REGULAR_OPEN && bar.t <= dayStart + LAST_CONTINUOUS_BAR && (last === null || bar.t > last.t)) last = bar;
  }
  return last === null ? PENDING : { kind: "substitute", price: last.c };
}

const isWeekday = (kstDay: number): boolean => {
  const weekday = (kstDay + 4) % 7;
  return weekday >= 1 && weekday <= 5;
};

export function summaryBehindTradingDay(summaryKstDay: number, todayKstDay: number, now: UnixSeconds): boolean {
  return summaryKstDay < todayKstDay && isWeekday(todayKstDay) && receivedFrom(now, todayKstDay, TRADING_DAY_OPENS);
}
