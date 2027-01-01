import { useMemo } from "react";
import type { TradingCapabilities } from "../../api/generated/contract/profile/TradingCapabilities";
import type { OrderSide } from "../../api/generated/OrderSide";
import { serverNow, useMarketSessionSeconds, useServerClock } from "../../api/serverClock";
import { useServerCalendarStore } from "../../api/serverMode";
import { describeMarketDay, tradingHoursForTime } from "../../lib/marketSession";
import { serverMarketClosedNow, useServerMarketClosed } from "../../stores/marketClosed";
import { useLiveGate } from "../workspace/windowVisibility";
import { type AfterHoursOrderGate, afterHoursOrderGate, closePriceOf, type CloseSources } from "./afterHoursOrder";
import type { OrderCommands } from "./orderCommand";

export function useAfterHoursOrderGate(capabilities: TradingCapabilities): AfterHoursOrderGate {
  const now = useMarketSessionSeconds(useLiveGate(), false);
  const { closedToday } = describeMarketDay(now, useServerMarketClosed());
  const tradingHours = useServerCalendarStore((state) => state.tradingHours);
  return useMemo(() => afterHoursOrderGate({ now, closedToday, capabilities, hours: tradingHoursForTime(now, tradingHours) }), [now, closedToday, capabilities, tradingHours]);
}

export function placeAfterHoursNow(commands: Pick<OrderCommands, "placeAfterHours">, capabilities: TradingCapabilities, side: OrderSide, closes: CloseSources): void {
  const gate = afterHoursGateNow(capabilities);
  if (gate.kind === "open") commands.placeAfterHours(side, { session: gate.session, closePrice: closePriceOf(gate.session, closes), fillsFrom: gate.fillsFrom });
}

export function afterHoursGateNow(capabilities: TradingCapabilities): AfterHoursOrderGate {
  const now = Math.floor(serverNow(useServerClock.getState().serverTimeOrigin) / 1000);
  const { closedToday } = describeMarketDay(now, serverMarketClosedNow());
  const hours = tradingHoursForTime(now, useServerCalendarStore.getState().tradingHours);
  return afterHoursOrderGate({ now, closedToday, capabilities, hours });
}
