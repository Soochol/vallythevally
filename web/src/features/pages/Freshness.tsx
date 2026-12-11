import { useEffect, useState, type ReactNode } from "react";
import { formatKstClockSeconds } from "../../chart/time";
import { describeMarketDay } from "../../lib/marketSession";
import { useServerMarketClosed } from "../../stores/marketClosed";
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

export type FreshnessTone = "ok" | "closed" | "failed" | "stale";

export interface FreshnessViewModel {
  readonly tone: FreshnessTone;
  readonly stale: boolean;
  readonly lastReceivedAt: number | null | undefined;
  readonly content: ReactNode;
}

function isStale(
  clock: FreshnessClock | undefined,
  now: number,
  waitTimedOut: boolean,
  live: boolean,
): boolean {
  if (clock === undefined || clock.receivedAt === undefined) return false;
  if (!live) return false;
  if (clock.receivedAt === null) return waitTimedOut;
  return now - clock.receivedAt > STALE_AFTER_SECONDS;
}

export function useFreshnessView(source: FreshnessSource | undefined): FreshnessViewModel | null {
  const now = useServerTime();
  const serverClosed = useServerMarketClosed();
  const [timedOutWaitKey, setTimedOutWaitKey] = useState<string | null>(null);

  const resolved = source === undefined
    ? null
    : typeof source === "function"
      ? source(now, serverClosed)
      : source;
  const clock = resolved?.clock;
  const content = resolved?.content;
  const waitKey = resolved?.waitKey ?? "";
  const { openNow } = describeMarketDay(now, serverClosed);
  const live = clock?.live ?? openNow;
  const waiting = resolved !== null && live && clock?.receivedAt === null;

  useEffect(() => {
    if (!waiting) {
      setTimedOutWaitKey(null);
      return;
    }
    setTimedOutWaitKey((prev) => (prev === waitKey ? prev : null));
    const timer = setTimeout(() => {
      setTimedOutWaitKey(waitKey);
    }, STALE_AFTER_SECONDS * 1000 + 1);
    return () => clearTimeout(timer);
  }, [waiting, waitKey]);

  if (resolved === null || (clock === undefined && !content)) return null;

  const waitTimedOut = waiting && timedOutWaitKey === waitKey;
  const stale = isStale(clock, now, waitTimedOut, live);
  const tone: FreshnessTone = stale
    ? "stale"
    : clock?.failed
      ? "failed"
      : clock?.live === false || (!live && clock?.receivedAt != null)
        ? "closed"
        : "ok";
  return {
    tone,
    stale,
    lastReceivedAt: clock?.receivedAt,
    content,
  };
}

export function FreshnessDisplay({ view }: { readonly view: FreshnessViewModel }) {
  return (
    <div className="page-frame-freshness" role="status" aria-label="자료 신선도" data-tone={view.tone}>
      <span className="freshness-dot" aria-hidden="true" />
      <span className="freshness-text">
        {view.stale && (
          <span className="freshness-missed">
            받지 못함 · 마지막 {view.lastReceivedAt == null ? "—" : formatKstClockSeconds(view.lastReceivedAt)}
          </span>
        )}
        {view.content}
      </span>
    </div>
  );
}

export function Freshness({ source }: { readonly source: FreshnessSource }) {
  const view = useFreshnessView(source);
  return view === null ? null : <FreshnessDisplay view={view} />;
}
