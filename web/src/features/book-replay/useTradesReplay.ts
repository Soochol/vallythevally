import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { bookReplayTradesQueryKey, TODAY_REFETCH_MS, useBookReplayDays, useBookReplayTrades } from "../../api/bookReplay";
import type { BookReplayTrades } from "../../api/generated/BookReplayTrades";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Venue } from "../../api/generated/Venue";
import type { WindowId } from "../../layout/kinds";
import { serverNow, useServerClock } from "../../stores/serverClock";
import { gapContaining } from "../brokers/history";
import { projectTickReplayTrades } from "../tick-replay/projections";
import { useTickReplayFrame, useTickReplayMatch } from "../tick-replay/scope";
import { kstDateOf } from "./replay";
import { projectTradesReplay, type TradesReplayView } from "./tradesReplay";
import type { WorkspaceReplayCursor } from "./useWorkspaceReplayCursor";

export { projectTradesReplay, type TradesReplayView };

const TRADES_DEBOUNCE_MS = 80;

interface SettledTarget {
  readonly code: SymbolCode;
  readonly date: string;
  readonly untilSec: number;
}

export function useTradesReplay(
  code: SymbolCode,
  cursor: WorkspaceReplayCursor,
  venue: Venue,
  minWon: number,
  windowId?: WindowId,
): TradesReplayView {
  const tickMatch = useTickReplayMatch(windowId, code);
  const tickFrame = useTickReplayFrame(tickMatch?.engine ?? null);
  const queryClient = useQueryClient();
  const pointed = tickMatch === null && cursor.kind === "pointed" ? cursor : null;
  const [settled, setSettled] = useState<SettledTarget | null>(() =>
    pointed === null ? null : { code, date: pointed.date, untilSec: pointed.secondOfDay },
  );
  const settledRef = useRef(settled);
  settledRef.current = settled;

  useEffect(() => {
    if (pointed === null) {
      setSettled(null);
      return;
    }
    const nextTarget: SettledTarget = { code, date: pointed.date, untilSec: pointed.secondOfDay };
    const cached = queryClient.getQueryData<BookReplayTrades>(
      bookReplayTradesQueryKey(code, pointed.date, pointed.secondOfDay, venue, minWon),
    );
    if (cached !== undefined) {
      setSettled(nextTarget);
      return;
    }
    const current = settledRef.current;
    if (current === null || current.code !== code || current.date !== pointed.date) {
      setSettled(nextTarget);
      return;
    }
    if (current.untilSec === pointed.secondOfDay) return;
    const timer = window.setTimeout(() => setSettled(nextTarget), TRADES_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [code, pointed?.date, pointed?.secondOfDay, venue, minWon, queryClient]);

  const activeTarget = pointed !== null && settled !== null && settled.code === code && settled.date === pointed.date ? settled : null;
  const targetAligned = activeTarget !== null && pointed !== null && activeTarget.untilSec === pointed.secondOfDay;
  const serverTimeOrigin = useServerClock((state) => (pointed === null ? null : state.serverTimeOrigin));
  const today = pointed === null ? undefined : kstDateOf(Math.floor(serverNow(serverTimeOrigin) / 1000));
  const query = useBookReplayTrades(
    code,
    activeTarget?.date ?? null,
    activeTarget?.untilSec ?? null,
    venue,
    minWon,
    { enabled: activeTarget !== null, isToday: pointed?.isToday },
  );
  const days = useBookReplayDays(code, pointed !== null).data?.days;

  const retryDelay = (() => {
    if (pointed === null || !pointed.isToday || !targetAligned || query.isFetching) return null;
    if (query.isError) return Math.max(0, TODAY_REFETCH_MS - Math.max(0, Date.now() - query.errorUpdatedAt));
    if (query.data === undefined) return null;
    const lastRowSec = query.data.trades.reduce((max, row) => Math.max(max, row.secondOfDay), -1);
    const needsRefresh =
      query.data.coverage !== "collected" ||
      lastRowSec < pointed.secondOfDay ||
      gapContaining(query.data.gaps, pointed.at) !== null;
    if (!needsRefresh) return null;
    return Math.max(0, TODAY_REFETCH_MS - Math.max(0, Date.now() - query.dataUpdatedAt));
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
        data: targetAligned ? query.data : undefined,
        isPending: !targetAligned || query.isPending,
        isError: targetAligned && query.isError,
      },
      days,
      today,
    );
  }, [tickMatch, tickFrame, minWon, cursor, targetAligned, query.data, query.isPending, query.isError, days, today]);
}
