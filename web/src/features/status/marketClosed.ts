import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { kstIsoDate } from "../../lib/kst";
import { useServerModeStore } from "../../public-mode/serverMode";
import { useRealtimeStore } from "../../stores/realtime";

export function resolveMarketClosedToday(
  liveClosed: boolean | undefined,
  modeClosed: boolean,
  modeDay: string | null,
  nowSec?: UnixSeconds,
): boolean {
  if (typeof liveClosed === "boolean") return liveClosed;
  if (!modeClosed) return false;
  if (modeDay !== null && nowSec !== undefined && modeDay !== kstIsoDate(nowSec)) return false;
  return true;
}

export function useMarketClosedOverride(): boolean | undefined {
  return useRealtimeStore((s) =>
    s.connection.socket === "open" && typeof s.connection.status.marketClosedToday === "boolean"
      ? s.connection.status.marketClosedToday
      : undefined,
  );
}

export function useMarketClosedToday(nowSec?: UnixSeconds): boolean {
  const liveClosed = useMarketClosedOverride();
  const modeClosed = useServerModeStore((s) => s.marketClosedToday);
  const modeDay = useServerModeStore((s) => s.marketClosedDay);
  return resolveMarketClosedToday(liveClosed, modeClosed, modeDay, nowSec);
}
