import { useMemo } from "react";
import { useServerCalendarStore } from "../../api/serverMode";
import { useServerMarketClosed } from "../../stores/marketClosed";
import type { TradingCalendar } from "./afterHoursSlot";

export function useTradingCalendar(): TradingCalendar {
  const closedDays = useServerCalendarStore((state) => state.closedDays);
  const openOverrides = useServerCalendarStore((state) => state.openOverrides);
  const closedToday = useServerMarketClosed();
  return useMemo(() => ({ closedDays, openOverrides, closedToday }), [closedDays, openOverrides, closedToday]);
}
