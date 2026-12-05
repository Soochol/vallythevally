import { useEffect, useState } from "react";
import { useOutageStore } from "./outageStore";
import { pauseDeadline, serverSecondsNow } from "./upstreamOutage";

export function useOutagePausedInterval(intervalMs: number): number | false {
  const outage = useOutageStore((state) => state.outage);
  const deadline = outage === null ? null : pauseDeadline(outage);
  const [, wake] = useState(0);
  useEffect(() => {
    if (deadline === null) return;
    const waitMs = (deadline - serverSecondsNow()) * 1000;
    if (waitMs <= 0) return;
    const timer = setTimeout(() => wake((n) => n + 1), waitMs);
    return () => clearTimeout(timer);
  }, [deadline]);
  return deadline !== null && serverSecondsNow() < deadline ? false : intervalMs;
}
