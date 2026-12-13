import { useEffect, useState } from "react";
import { serverNow, useServerClock, useServerSeconds } from "../../api/serverClock";

const MINUTE_MS = 60_000;

export type ServerTimeTick = "second" | "minute";

function useServerMinuteTime(enabled: boolean): number {
  const origin = useServerClock((s) => s.serverTimeOrigin);
  const [now, setNow] = useState(() => serverNow(origin) / 1000);
  useEffect(() => {
    if (!enabled) return;
    const read = () => setNow(serverNow(origin) / 1000);
    read();
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      timer = setTimeout(() => {
        read();
        schedule();
      }, MINUTE_MS - (serverNow(origin) % MINUTE_MS) + 50);
    };
    schedule();
    return () => clearTimeout(timer);
  }, [origin, enabled]);
  return now;
}

export function useServerTime(tick: ServerTimeTick = "second"): number {
  const secondNow = useServerSeconds(tick === "second");
  const minuteNow = useServerMinuteTime(tick === "minute");
  return tick === "second" ? secondNow : minuteNow;
}
