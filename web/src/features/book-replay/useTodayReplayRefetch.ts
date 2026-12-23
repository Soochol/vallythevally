import { useEffect } from "react";
import { TODAY_REFETCH_MS } from "../../api/bookReplay";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { serverNow, useServerClock } from "../../api/serverClock";
import { remainingRefreshDelayMs } from "./replay";
import type { WorkspaceReplayCursor } from "./useWorkspaceReplayCursor";

type PointedReplayCursor = Extract<WorkspaceReplayCursor, { readonly kind: "pointed" }>;

interface TodayReplayQuery<TData> {
  readonly data: TData | undefined;
  readonly isFetching: boolean;
  readonly isError: boolean;
  readonly dataUpdatedAt: number;
  readonly errorUpdatedAt: number;
  readonly refetch: (options?: { readonly cancelRefetch?: boolean }) => Promise<unknown>;
}

export function useTodayReplayRefetch<TData>(
  pointed: PointedReplayCursor | null,
  query: TodayReplayQuery<TData>,
  delayForData: (
    data: TData,
    pointed: PointedReplayCursor,
    nowSec: UnixSeconds,
    updatedAtMs: number,
    nowMs: number,
    intervalMs: number,
  ) => number | null,
): void {
  const delayNow = () => {
    if (pointed === null || !pointed.isToday || query.isFetching) return null;
    const nowMs = Date.now();
    if (query.isError) return remainingRefreshDelayMs(query.errorUpdatedAt, nowMs, TODAY_REFETCH_MS);
    if (query.data === undefined) return null;
    const nowSec = Math.floor(serverNow(useServerClock.getState().serverTimeOrigin) / 1000);
    return delayForData(query.data, pointed, nowSec, query.dataUpdatedAt, nowMs, TODAY_REFETCH_MS);
  };
  const retryDelay = delayNow();

  useEffect(() => {
    const armDelay = delayNow();
    if (armDelay === null) return;
    if (armDelay === 0) {
      void query.refetch({ cancelRefetch: false });
      return;
    }
    const timer = window.setTimeout(() => {
      void query.refetch({ cancelRefetch: false });
    }, armDelay);
    return () => window.clearTimeout(timer);
  }, [retryDelay, query.refetch, query.dataUpdatedAt, query.errorUpdatedAt, pointed]);
}
