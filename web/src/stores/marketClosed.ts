import type { SymbolCode } from "../api/generated/SymbolCode";
import type { UnixSeconds } from "../api/generated/UnixSeconds";
import { useSymbolInfo } from "../api/queries";
import { useMarketSessionSeconds } from "../api/serverClock";
import { describeMarketDay, isAfterMarketUnsupported, isSymbolRegularClosed, type MarketDayState, tradingHoursForTime } from "../lib/marketSession";
import { useServerCalendarStore, useServerModeStore } from "../api/serverMode";
import { useRealtimeStore } from "./realtime";

export function resolveServerClosedToday(
  liveClosed: boolean | undefined,
  modeClosed: boolean | null,
): boolean | undefined {
  if (typeof liveClosed === "boolean") return liveClosed;
  if (typeof modeClosed === "boolean") return modeClosed;
  return undefined;
}

const liveClosedOf = ({ connection }: ReturnType<typeof useRealtimeStore.getState>): boolean | undefined =>
  connection.socket === "open" && typeof connection.status.marketClosedToday === "boolean" ? connection.status.marketClosedToday : undefined;

export function serverMarketClosedNow(): boolean | undefined {
  return resolveServerClosedToday(liveClosedOf(useRealtimeStore.getState()), useServerModeStore.getState().marketClosedToday);
}

export function useServerMarketClosed(): boolean | undefined {
  const liveClosed = useRealtimeStore(liveClosedOf);
  const modeClosed = useServerModeStore((s) => s.marketClosedToday);
  return resolveServerClosedToday(liveClosed, modeClosed);
}

export function useMarketDayState(nowSec: UnixSeconds): MarketDayState {
  const tradingHours = useServerCalendarStore((state) => state.tradingHours);
  return describeMarketDay(nowSec, useServerMarketClosed(), tradingHoursForTime(nowSec, tradingHours));
}

export function useSymbolRegularClosed(code: SymbolCode | null): boolean {
  const info = useSymbolInfo(code).data;
  const candidate = isAfterMarketUnsupported(info);
  const nowSec = useMarketSessionSeconds(candidate, false);
  const closedToday = useServerMarketClosed();
  const tradingHours = useServerCalendarStore((state) => state.tradingHours);
  return candidate && isSymbolRegularClosed(info, nowSec, closedToday, tradingHoursForTime(nowSec, tradingHours));
}
