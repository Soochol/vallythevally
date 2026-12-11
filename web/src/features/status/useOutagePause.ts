import { useEffect, useState } from "react";
import { useServerClock } from "../../stores/serverClock";
import { useOutageStore } from "../../api/outage/outageStore";
import { pauseDeadline, serverSecondsNow } from "../../api/outage/upstreamOutage";
import { useRealtimeFlowing } from "./useRealtimeFlowing";

export function useOutagePausedInterval(intervalMs: number): number | false {
  const outage = useOutageStore((state) => state.outage);
  const clockOrigin = useServerClock((state) => state.serverTimeOrigin);
  const flowing = useRealtimeFlowing();
  const deadline = outage === null || flowing ? null : pauseDeadline(outage);
  const [wakes, wake] = useState(0);
  useEffect(() => {
    if (deadline === null) return;
    const waitMs = (deadline - serverSecondsNow()) * 1000;
    if (waitMs <= 0) return;
    const timer = setTimeout(() => wake((n) => n + 1), waitMs);
    return () => clearTimeout(timer);
  }, [deadline, clockOrigin, wakes]);
  return deadline !== null && serverSecondsNow() < deadline ? false : intervalMs;
}
