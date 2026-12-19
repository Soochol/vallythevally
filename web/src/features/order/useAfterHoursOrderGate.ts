import { useMemo } from "react";
import type { TradingCapabilities } from "../../api/generated/contract/profile/TradingCapabilities";
import { useMarketSessionSeconds } from "../../api/serverClock";
import { describeMarketDay } from "../../lib/marketSession";
import { useServerMarketClosed } from "../../stores/marketClosed";
import { useLiveGate } from "../workspace/windowVisibility";
import { type AfterHoursOrderGate, afterHoursOrderGate } from "./afterHoursOrder";

export function useAfterHoursOrderGate(capabilities: TradingCapabilities): AfterHoursOrderGate {
  const now = useMarketSessionSeconds(useLiveGate(), false);
  const { closedToday } = describeMarketDay(now, useServerMarketClosed());
  return useMemo(() => afterHoursOrderGate({ now, closedToday, capabilities }), [now, closedToday, capabilities]);
}
