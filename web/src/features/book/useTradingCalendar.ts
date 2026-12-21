import { useMemo } from "react";
import { useServerCalendarStore } from "../../api/serverMode";
import { serverMarketClosedNow, useServerMarketClosed } from "../../stores/marketClosed";
import type { TradingCalendar } from "./afterHoursSlot";

export function tradingCalendarNow(): TradingCalendar {
  const { closedDays, openOverrides, tradingHours } = useServerCalendarStore.getState();
  return { closedDays, openOverrides, tradingHours, closedToday: serverMarketClosedNow() };
}

export function useTradingCalendar(): TradingCalendar {
  const closedDays = useServerCalendarStore((state) => state.closedDays);
  const openOverrides = useServerCalendarStore((state) => state.openOverrides);
  const tradingHours = useServerCalendarStore((state) => state.tradingHours);
  const closedToday = useServerMarketClosed();
  return useMemo(() => ({ closedDays, openOverrides, tradingHours, closedToday }), [closedDays, openOverrides, tradingHours, closedToday]);
}
