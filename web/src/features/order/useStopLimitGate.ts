import { useMemo } from "react";
import type { TradingCapabilities } from "../../api/generated/contract/profile/TradingCapabilities";
import { serverNow, useMarketSessionSeconds, useServerClock } from "../../api/serverClock";
import { useServerCalendarStore } from "../../api/serverMode";
import { describeMarketDay, tradingHoursForTime } from "../../lib/marketSession";
import { serverMarketClosedNow, useServerMarketClosed } from "../../stores/marketClosed";
import { useLiveGate } from "../workspace/windowVisibility";
import { type StopLimitGate, stopLimitGate } from "./priceReach";

export function useStopLimitGate(capabilities: TradingCapabilities): StopLimitGate {
  const now = useMarketSessionSeconds(useLiveGate(), true);
  const { closedToday } = describeMarketDay(now, useServerMarketClosed());
  const tradingHours = useServerCalendarStore((state) => state.tradingHours);
  return useMemo(() => stopLimitGate({ now, closedToday, capabilities, hours: tradingHoursForTime(now, tradingHours) }), [now, closedToday, capabilities, tradingHours]);
}

export function stopLimitGateNow(capabilities: TradingCapabilities): StopLimitGate {
  const now = Math.floor(serverNow(useServerClock.getState().serverTimeOrigin) / 1000);
  const { closedToday } = describeMarketDay(now, serverMarketClosedNow());
  const hours = tradingHoursForTime(now, useServerCalendarStore.getState().tradingHours);
  return stopLimitGate({ now, closedToday, capabilities, hours });
}
