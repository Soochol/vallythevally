import { formatKstClockSeconds } from "../../lib/time";
import { useServerSeconds } from "../../api/serverClock";
import { SessionMoments } from "../session-moments/SessionMoments";
import { useMarketDayState } from "../../stores/marketClosed";
import { useDocumentVisible } from "../workspace/windowVisibility";

export function TopbarClock({ hidden = false }: { readonly hidden?: boolean } = {}) {
  const documentVisible = useDocumentVisible();
  const nowSec = useServerSeconds(documentVisible);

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
