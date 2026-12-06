import { useEffect, useMemo } from "react";
import { TODAY_REFETCH_MS, useBookReplayDays, useBookReplayTradesDay } from "../../api/bookReplay";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Venue } from "../../api/generated/Venue";
import type { WindowId } from "../../layout/kinds";
import { serverNow, useServerClock } from "../../stores/serverClock";
import { projectTickReplayTrades } from "../tick-replay/projections";
import { useTickReplayFrame, useTickReplayMatch } from "../tick-replay/scope";
import { projectTradesReplay, todayTradesRefreshDelayMs, type TradesReplayView } from "./tradesReplay";
import type { WorkspaceReplayCursor } from "./useWorkspaceReplayCursor";

export { projectTradesReplay, type TradesReplayView };

export function useTradesReplay(
  code: SymbolCode,
  cursor: WorkspaceReplayCursor,
  venue: Venue,
  minWon: number,
  windowId?: WindowId,
): TradesReplayView {
  const tickMatch = useTickReplayMatch(windowId, code);
  const tickFrame = useTickReplayFrame(tickMatch?.engine ?? null);
  const pointed = tickMatch === null && cursor.kind === "pointed" ? cursor : null;
  const query = useBookReplayTradesDay(code, pointed?.date ?? null, {
    enabled: pointed !== null,
    isToday: pointed?.isToday,
  });
  const days = useBookReplayDays(code, pointed !== null).data?.days;

  const retryDelay = (() => {
    if (pointed === null || !pointed.isToday || query.isFetching) return null;
    if (query.isError) return Math.max(0, TODAY_REFETCH_MS - Math.max(0, Date.now() - query.errorUpdatedAt));
    if (query.data === undefined) return null;
    const nowSec = Math.floor(serverNow(useServerClock.getState().serverTimeOrigin) / 1000);
    return todayTradesRefreshDelayMs(
      query.data,
      pointed.bar,
      nowSec,
      pointed.secondOfDay,
      pointed.at,
      query.dataUpdatedAt,
      Date.now(),
      TODAY_REFETCH_MS,
    );
  })();

  useEffect(() => {
    if (retryDelay === null) return;
    if (retryDelay === 0) {
      void query.refetch({ cancelRefetch: false });
      return;
    }
    const timer = window.setTimeout(() => {
      void query.refetch({ cancelRefetch: false });
    }, retryDelay);
    return () => window.clearTimeout(timer);
  }, [retryDelay, query.refetch, query.dataUpdatedAt, query.errorUpdatedAt, pointed]);

  return useMemo(() => {
    if (tickMatch !== null) return projectTickReplayTrades(tickMatch, tickFrame, minWon);
    return projectTradesReplay(
      cursor,
      {
        data: query.data,
        isPending: query.isPending,
        isError: query.isError,
      },
      venue,
      minWon,
      days,
    );
  }, [tickMatch, tickFrame, cursor, query.data, query.isPending, query.isError, venue, minWon, days]);
}
