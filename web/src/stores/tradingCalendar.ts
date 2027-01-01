import { useMemo } from "react";
import { serverNow, useMarketSessionSeconds, useServerClock } from "../api/serverClock";
import { useServerCalendarStore } from "../api/serverMode";
import { kstDay, kstDayStartOf } from "../lib/kst";
import { calendarWithToday, type TradingCalendar } from "../lib/tradingCalendar";
import { serverMarketClosedNow, useServerMarketClosed } from "./marketClosed";

export function tradingCalendarNow(): TradingCalendar {
  const now = Math.floor(serverNow(useServerClock.getState().serverTimeOrigin) / 1000);
  return calendarWithToday(useServerCalendarStore.getState(), now, serverMarketClosedNow());
}

export function useTradingCalendar(): TradingCalendar {
  const calendar = useServerCalendarStore();
  const closedToday = useServerMarketClosed();
  const today = kstDay(useMarketSessionSeconds(true, false));
  return useMemo(() => calendarWithToday(calendar, kstDayStartOf(today), closedToday), [calendar, today, closedToday]);
}
