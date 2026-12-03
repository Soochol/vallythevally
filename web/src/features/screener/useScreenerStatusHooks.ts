import { useEffect, useReducer } from "react";
import type { ApiErrorBody } from "../../api/generated/ApiErrorBody";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import { useScreenerStatus } from "../../api/screener";
import { formatKstClockSeconds } from "../../chart/time";
import { type UpdateRetry, updateRetry } from "../../lib/screener";
import { useScreenerStore } from "../../stores/screener";
import { useSelectionStore } from "../../stores/selection";
import { serverNow, useServerClock } from "../../stores/serverClock";

export const STATUS_POLL_MS = 1_000;

const reasonOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

export const showUpdateCommandError = (e: unknown) =>
  useSelectionStore.getState().showToast(`업데이트 명령을 보내지 못했습니다: ${reasonOf(e)}`);

export function useStoreStatus(pollWhileUpdatingMs: number) {
  const query = useScreenerStatus(pollWhileUpdatingMs);
  const seeStatus = useScreenerStore((s) => s.seeStatus);
  useEffect(() => {
    if (query.data) seeStatus(query.data);
  }, [query.data, query.dataUpdatedAt, seeStatus]);
  return query;
}

export function useUpdateRetry(error: ApiErrorBody | null): UpdateRetry | null {
  const origin = useServerClock((s) => s.serverTimeOrigin);
  const [wakes, wake] = useReducer((n: number) => n + 1, 0);
  const retry = error && updateRetry(error, serverNow(origin));
  const opensAt = retry?.kind === "waiting" ? retry.opensAt : null;
  useEffect(() => {
    if (opensAt === null) return;
    const id = setTimeout(wake, opensAt * 1000 - serverNow(origin));
    return () => clearTimeout(id);
  }, [opensAt, origin, wakes]);
  return retry;
}

export function useAutoRetryClock(retryAt: UnixSeconds | null): string | null {
  const origin = useServerClock((s) => s.serverTimeOrigin);
  const [wakes, wake] = useReducer((n: number) => n + 1, 0);
  const now = serverNow(origin);
  const opensAt = retryAt !== null ? retryAt + 1 : null;
  const active = opensAt !== null && opensAt * 1000 > now ? opensAt : null;
  useEffect(() => {
    if (active === null) return;
    const id = setTimeout(wake, active * 1000 - serverNow(origin));
    return () => clearTimeout(id);
  }, [active, origin, wakes]);
  return active === null ? null : `${formatKstClockSeconds(active)}부터`;
}
