import { useEffect, useState } from "react";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { formatKstClockSeconds } from "../../chart/time";
import { marketSession, sessionLabelOf } from "../../lib/marketSession";
import { serverNow, useServerClock } from "../../stores/serverClock";
import { SessionMoments } from "../session-moments/SessionMoments";
import { useMarketClosedOverride, useMarketClosedToday } from "../status/marketClosed";

function nextSecondDelayMs(nowMs: number): number {
  const remainder = ((Math.floor(nowMs) % 1000) + 1000) % 1000;
  return Math.max(16, 1000 - remainder);
}

export function TopbarClock({ hidden = false }: { readonly hidden?: boolean } = {}) {
  const origin = useServerClock((s) => s.serverTimeOrigin);
  const [nowSec, setNowSec] = useState<UnixSeconds>(() => Math.floor(serverNow(origin) / 1000));

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const syncAndSchedule = () => {
      const nowMs = serverNow(origin);
      setNowSec(Math.floor(nowMs / 1000));
      timer = setTimeout(syncAndSchedule, nextSecondDelayMs(nowMs));
    };
    syncAndSchedule();
    return () => clearTimeout(timer);
  }, [origin]);

  const liveOverride = useMarketClosedOverride();
  const closedToday = useMarketClosedToday(nowSec);
  const clockText = formatKstClockSeconds(nowSec);
  const session = marketSession(nowSec, closedToday, liveOverride);
  const sessionLabel = sessionLabelOf(session, nowSec, closedToday, liveOverride);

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
