import { useEffect, useState } from "react";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { formatKstClockSeconds } from "../../chart/time";
import { serverNow, useServerClock } from "../../stores/serverClock";
import { SessionMoments } from "../session-moments/SessionMoments";
import { useMarketDayState } from "../../stores/marketClosed";

function nextSecondDelayMs(nowMs: number): number {
  const remainder = ((Math.floor(nowMs) % 1000) + 1000) % 1000;
  return Math.max(16, 1000 - remainder);
}

export function TopbarClock({ hidden = false }: { readonly hidden?: boolean } = {}) {
  const origin = useServerClock((s) => s.serverTimeOrigin);
  const [nowSec, setNowSec] = useState<UnixSeconds>(() => Math.floor(serverNow(origin) / 1000));

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      clearTimeout(timer);
      timer = undefined;
    };
    const syncAndSchedule = () => {
      const nowMs = serverNow(origin);
      setNowSec(Math.floor(nowMs / 1000));
      timer = setTimeout(syncAndSchedule, nextSecondDelayMs(nowMs));
    };
    const followVisibility = () => {
      stop();
      if (document.visibilityState !== "hidden") syncAndSchedule();
    };
    followVisibility();
    document.addEventListener("visibilitychange", followVisibility);
    return () => {
      document.removeEventListener("visibilitychange", followVisibility);
      stop();
    };
  }, [origin]);

  const { closedToday, session, sessionLabel } = useMarketDayState(nowSec);
  const clockText = formatKstClockSeconds(nowSec);

  return (
    <time
      className="topbar-clock"
      dateTime={new Date(nowSec * 1000).toISOString()}
      aria-label={`한국 시각 ${clockText} ${sessionLabel}`}
      aria-hidden={hidden || undefined}
      title={`KST ${clockText} · ${sessionLabel}`}
      data-testid="topbar-clock"
      data-session={session}
    >
      <span className="topbar-clock-time">{clockText}</span>
      <span className="topbar-clock-session">{sessionLabel}</span>
      <SessionMoments nowSec={nowSec} session={session} closedToday={closedToday} />
    </time>
  );
}
