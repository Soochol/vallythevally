import { useState, type ReactNode } from "react";
import { formatKstClockSeconds } from "../../chart/time";
import { describeMarketDay } from "../../lib/marketSession";
import { useServerMarketClosed } from "../status/marketClosed";
import { useServerTime } from "../status/useServerTime";

export const STALE_AFTER_SECONDS = 60;

export interface FreshnessClock {
  receivedAt?: number | null;
  live?: boolean;
  failed?: boolean;
}

export interface FreshnessState {
  clock?: FreshnessClock;
  content?: ReactNode;
}

export type FreshnessRenderer = (nowSec: number, serverClosed: boolean | undefined) => FreshnessState;

function isStale(clock: FreshnessClock | undefined, now: number, since: number, live: boolean): boolean {
  if (clock === undefined || clock.receivedAt === undefined) return false;
  if (!live) return false;
  return now - (clock.receivedAt ?? since) > STALE_AFTER_SECONDS;
}

export function Freshness({
  clock,
  since,
  render,
  children,
}: {
  clock?: FreshnessClock;
  since?: number;
  render?: FreshnessRenderer;
  children?: ReactNode;
}) {
  const now = useServerTime();
  const [mountedAt] = useState(now);
  const serverClosed = useServerMarketClosed();
  const rendered = render ? render(now, serverClosed) : undefined;
  const resolvedClock = rendered ? rendered.clock : clock;
  const content = rendered ? rendered.content : children;
  if (resolvedClock === undefined && !content) return null;
  const { openNow } = describeMarketDay(now, serverClosed);
  const live = resolvedClock?.live ?? openNow;
  const stale = isStale(resolvedClock, now, since ?? mountedAt, live);
  const tone = stale
    ? "stale"
    : resolvedClock?.failed
      ? "failed"
      : resolvedClock?.live === false || (!live && resolvedClock?.receivedAt != null)
        ? "closed"
        : "ok";
  const last = resolvedClock?.receivedAt;
  return (
    <div className="page-frame-freshness" role="status" aria-label="자료 신선도" data-tone={tone}>
      <span className="freshness-dot" aria-hidden="true" />
      <span className="freshness-text">
        {stale && <span className="freshness-missed">받지 못함 · 마지막 {last == null ? "—" : formatKstClockSeconds(last)}</span>}
        {content}
      </span>
    </div>
  );
}
