import { useMemo } from "react";
import { useBookReplayDays, useBookReplayTradesDay } from "../../api/bookReplay";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Venue } from "../../api/generated/Venue";
import type { WindowId } from "../../layout/kinds";
import { projectTickReplayTrades, sameTradesFrame } from "../tick-replay/projections";
import { useTickReplayFrame, useTickReplayMatch } from "../tick-replay/scope";
import { projectTradesReplay, todayTradesRefreshDelayMs, type TradesReplayView } from "./tradesReplay";
import { useTodayReplayRefetch } from "./useTodayReplayRefetch";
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
  const tickFrame = useTickReplayFrame(tickMatch?.engine ?? null, sameTradesFrame);
  const pointed = tickMatch === null && cursor.kind === "pointed" ? cursor : null;
  const query = useBookReplayTradesDay(code, pointed?.date ?? null, {
    enabled: pointed !== null,
    isToday: pointed?.isToday,
  });
  const days = useBookReplayDays(code, pointed !== null).data?.days;

  useTodayReplayRefetch(pointed, query, (data, currentPointed, nowSec, updatedAtMs, nowMs, intervalMs) =>
    todayTradesRefreshDelayMs(
      data,
      currentPointed.bar,
      nowSec,
      currentPointed.secondOfDay,
      currentPointed.at,
      updatedAtMs,
      nowMs,
      intervalMs,
    ),
  );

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
