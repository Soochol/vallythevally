import { useState, type ReactNode } from "react";
import { formatKstClockSeconds } from "../../chart/time";
import { kstIsoDate } from "../../lib/kst";
import { isMarketOpenForDay } from "../../lib/marketSession";
import { useMarketClosedOverride, useMarketClosedToday } from "../status/marketClosed";
import { useServerTime } from "../status/useServerTime";

export const STALE_AFTER_SECONDS = 60;

export interface FreshnessClock {
  receivedAt?: number | null;
  live?: boolean;
  weekendOpenDay?: string | null;
  failed?: boolean;
}

function isStale(clock: FreshnessClock | undefined, now: number, since: number, live: boolean): boolean {
  if (clock === undefined || clock.receivedAt === undefined) return false;
  if (!live) return false;
  return now - (clock.receivedAt ?? since) > STALE_AFTER_SECONDS;
}

export function Freshness({ clock, children }: { clock?: FreshnessClock; children?: ReactNode }) {
  const now = useServerTime();
  const [since] = useState(now);
  const liveOverride = useMarketClosedOverride();
  const closedToday = useMarketClosedToday(now);
  if (clock === undefined && !children) return null;
  const effectiveOverride =
    liveOverride !== undefined
      ? liveOverride
      : closedToday
        ? true
        : clock?.weekendOpenDay != null && clock.weekendOpenDay === kstIsoDate(now)
          ? false
          : undefined;
  const live = clock?.live ?? isMarketOpenForDay(now, effectiveOverride);
  const stale = isStale(clock, now, since, live);
  const tone = stale
    ? "stale"
    : clock?.failed
      ? "failed"
      : clock?.live === false || (!live && clock?.receivedAt != null)
        ? "closed"
        : "ok";
  const last = clock?.receivedAt;
  return (
    <div className="page-frame-freshness" role="status" aria-label="자료 신선도" data-tone={tone}>
      <span className="freshness-dot" aria-hidden="true" />
      <span className="freshness-text">
        {stale && <span className="freshness-missed">받지 못함 · 마지막 {last == null ? "—" : formatKstClockSeconds(last)}</span>}
        {children}
      </span>
    </div>
  );
}
