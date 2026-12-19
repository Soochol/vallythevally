import { useMemo } from "react";
import type { TradingCapabilities } from "../../api/generated/contract/profile/TradingCapabilities";
import { serverNow, useMarketSessionSeconds, useServerClock } from "../../api/serverClock";
import { describeMarketDay } from "../../lib/marketSession";
import { serverMarketClosedNow, useServerMarketClosed } from "../../stores/marketClosed";
import { useLiveGate } from "../workspace/windowVisibility";
import { type AfterHoursOrderGate, afterHoursOrderGate } from "./afterHoursOrder";

export function useAfterHoursOrderGate(capabilities: TradingCapabilities): AfterHoursOrderGate {
  const now = useMarketSessionSeconds(useLiveGate(), false);
  const { closedToday } = describeMarketDay(now, useServerMarketClosed());
  return useMemo(() => afterHoursOrderGate({ now, closedToday, capabilities }), [now, closedToday, capabilities]);
}

export function afterHoursGateNow(capabilities: TradingCapabilities): AfterHoursOrderGate {
  const now = Math.floor(serverNow(useServerClock.getState().serverTimeOrigin) / 1000);
  const { closedToday } = describeMarketDay(now, serverMarketClosedNow());
  return afterHoursOrderGate({ now, closedToday, capabilities });
}
