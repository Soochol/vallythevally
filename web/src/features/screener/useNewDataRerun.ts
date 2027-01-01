import { useEffect, useReducer, useRef } from "react";
import type { MinuteBarMode } from "../../api/generated/MinuteBarMode";
import type { ScreenerResult } from "../../api/generated/ScreenerResult";
import { serverNow, useServerClock } from "../../api/serverClock";
import { useServerCalendarStore } from "../../api/serverMode";
import { tradingHoursForDate } from "../../lib/marketSession";
import { nextMinuteConfirm } from "../../lib/screener";
import { useScreenerStore } from "../../stores/screener";
import type { LivePhase } from "./useScreenerLive";

function useDueMinuteBar(result: ScreenerResult | null, mode: MinuteBarMode): string | null {
  const origin = useServerClock((s) => s.serverTimeOrigin);
  const [wakes, wake] = useReducer((n: number) => n + 1, 0);
  const tradingHours = useServerCalendarStore((state) => state.tradingHours);
  const next = result?.minuteBasis ? nextMinuteConfirm(result.minuteBasis, result.asOf, mode, result.collectionCompletedAt, tradingHoursForDate(result.asOf.replaceAll("-", ""), tradingHours)) : null;
  const due = next !== null && serverNow(origin) >= next.confirmAtMs;
  useEffect(() => {
    if (next === null || due) return;
    const id = setTimeout(wake, Math.max(0, next.confirmAtMs - serverNow(origin)));
    return () => clearTimeout(id);
  }, [next, due, origin, wakes]);
  return next !== null && due ? `${next.period}:${next.barStart}` : null;
}

export function useNewDataRerun({
  phase,
  result,
  minuteBars,
  ready,
  onRerun,
}: {
  phase: LivePhase["kind"];
  result: ScreenerResult | null;
  minuteBars: MinuteBarMode;
  ready: boolean;
  onRerun(): void;
}): void {
  const storeVersion = useScreenerStore((s) => s.storeVersion);
  const dueBar = useDueMinuteBar(result, minuteBars);
  const latest = useRef({ storeVersion, dueBar });
  latest.current = { storeVersion, dueBar };
  const searched = useRef(latest.current);
  const rerun = useRef(onRerun);
  rerun.current = onRerun;
  useEffect(() => {
    if (phase === "polling") searched.current = latest.current;
  }, [phase]);
  useEffect(() => {
    if (!ready || (phase !== "closed" && phase !== "stopped")) return;
    const storeChanged = searched.current.storeVersion !== storeVersion;
    const barConfirmed = dueBar !== null && searched.current.dueBar !== dueBar;
    if (storeChanged || barConfirmed) rerun.current();
  }, [phase, storeVersion, dueBar, ready]);
}
