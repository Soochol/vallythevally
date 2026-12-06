import { useEffect, useRef, type ReactNode, type RefObject } from "react";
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
  waitKey?: string;
}

export type FreshnessSource =
  | FreshnessState
  | ((nowSec: number, serverClosed: boolean | undefined) => FreshnessState);

export interface FreshnessWaitState {
  key: string;
  startedAtMs: number;
}

function isStale(
  clock: FreshnessClock | undefined,
  now: number,
  waitingElapsedSec: number,
  live: boolean,
): boolean {
  if (clock === undefined || clock.receivedAt === undefined) return false;
  if (!live) return false;
  if (clock.receivedAt === null) return waitingElapsedSec > STALE_AFTER_SECONDS;
  return now - clock.receivedAt > STALE_AFTER_SECONDS;
}

export function Freshness({
  source,
  waitRef,
}: {
  source: FreshnessSource;
  waitRef?: RefObject<FreshnessWaitState | null>;
}) {
  const now = useServerTime();
  const serverClosed = useServerMarketClosed();
  const localWaitRef = useRef<FreshnessWaitState | null>(null);
  const tracker = waitRef ?? localWaitRef;
  const resolved = typeof source === "function" ? source(now, serverClosed) : source;
  const clock = resolved.clock;
  const content = resolved.content;
  const waitKey = resolved.waitKey ?? "";
  const { openNow } = describeMarketDay(now, serverClosed);
  const live = clock?.live ?? openNow;
  const waiting = live && clock?.receivedAt === null;

  useEffect(() => {
    if (!waiting) {
      tracker.current = null;
      return;
    }
    if (tracker.current === null || tracker.current.key !== waitKey) {
      tracker.current = { key: waitKey, startedAtMs: performance.now() };
    }
  }, [tracker, waiting, waitKey]);

  if (clock === undefined && !content) return null;
  const waitStart = waiting && tracker.current !== null && tracker.current.key === waitKey
    ? tracker.current.startedAtMs
    : null;
  const waitingElapsedSec = waitStart === null ? 0 : (performance.now() - waitStart) / 1000;
  const stale = isStale(clock, now, waitingElapsedSec, live);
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
        {content}
      </span>
    </div>
  );
}
