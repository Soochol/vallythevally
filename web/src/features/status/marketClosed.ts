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

export function useServerMarketClosed(): boolean | undefined {
  const liveClosed = useRealtimeStore((s) =>
    s.connection.socket === "open" && typeof s.connection.status.marketClosedToday === "boolean"
      ? s.connection.status.marketClosedToday
      : undefined,
  );
  const modeClosed = useServerModeStore((s) => s.marketClosedToday);
  return resolveServerClosedToday(liveClosed, modeClosed);
}

export function useMarketDayState(nowSec: UnixSeconds): MarketDayState {
  return describeMarketDay(nowSec, useServerMarketClosed());
}
