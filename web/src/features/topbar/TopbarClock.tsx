import { formatKstClockSeconds, formatKstDayWithWeekday } from "../../lib/time";
import { useServerSeconds } from "../../api/serverClock";
import { SessionMoments } from "../session-moments/SessionMoments";
import { useMarketDayState } from "../../stores/marketClosed";
import { useDocumentVisible } from "../workspace/windowVisibility";

export function TopbarClock() {
  const documentVisible = useDocumentVisible();
  const nowSec = useServerSeconds(documentVisible);

  const { closedToday, session, sessionLabel } = useMarketDayState(nowSec);
  const clockText = formatKstClockSeconds(nowSec);
  const secondsAt = clockText.lastIndexOf(":");

  return (
    <div className="topbar-clock" title={`KST ${clockText} · ${sessionLabel}`} data-testid="topbar-clock" data-session={session}>
      <time className="topbar-clock-line" dateTime={new Date(nowSec * 1000).toISOString()}>
        <span className="topbar-clock-time">{clockText.slice(0, secondsAt)}<span className="topbar-clock-seconds">{clockText.slice(secondsAt)}</span></span>
        <span className="topbar-clock-date">{formatKstDayWithWeekday(nowSec)}</span>
      </time>
      <span className="topbar-clock-session sr-only">{sessionLabel}</span>
      <SessionMoments nowSec={nowSec} session={session} closedToday={closedToday} />
    </div>
  );
}
