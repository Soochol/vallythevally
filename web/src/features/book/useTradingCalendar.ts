import { useMemo } from "react";
import { useServerCalendarStore } from "../../api/serverMode";
import { useServerMarketClosed } from "../../stores/marketClosed";
import type { TradingCalendar } from "./afterHoursSlot";

export function useTradingCalendar(): TradingCalendar {
  const closedDays = useServerCalendarStore((state) => state.closedDays);
  const openOverrides = useServerCalendarStore((state) => state.openOverrides);
  const tradingHours = useServerCalendarStore((state) => state.tradingHours);
  const closedToday = useServerMarketClosed();
  return useMemo(() => ({ closedDays, openOverrides, tradingHours, closedToday }), [closedDays, openOverrides, tradingHours, closedToday]);
}
