import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { describeMarketDay, type MarketDayState } from "../../lib/marketSession";
import { useServerModeStore } from "../../public-mode/serverMode";
import { useRealtimeStore } from "../../stores/realtime";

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
  return describeMarketDay(nowSec, useServerMarketClosed());
}
