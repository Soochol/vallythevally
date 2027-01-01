import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { TradingExecution } from "../../api/generated/TradingExecution";
import type { OwnTrade } from "../../chart/tradeMarks";
import { addDays, normalizeDay } from "../../journal/historyPlan";
import { useTradingExecutionHistory } from "../../journal/journalQueries";
import { fillsOfSymbol } from "../../journal/replayFills";
import { kstMidnightUnix } from "../../replay/replayModel";
import { usePendingDaysBackfill } from "../journal-page/usePendingDaysBackfill";
import { orderExecutionsQuery } from "../order/orderExecutionsQuery";
import { useTodayKst } from "../replay-fills/useReplayFills";

export const OWN_TRADE_DAYS = 90;
const TODAY_REFRESH_MS = 30_000;
const NO_TRADES: readonly OwnTrade[] = [];

export function tradesOfDay(day: string, executions: readonly TradingExecution[], code: SymbolCode): readonly OwnTrade[] {
  const midnight = kstMidnightUnix(day.replaceAll("-", ""));
  return fillsOfSymbol(executions, code).map(({ side, quantity, price, secondOfDay }) => ({ t: midnight + secondOfDay, side, quantity, price }));
}

export function useOwnTrades(code: SymbolCode, accountRef: string | null): readonly OwnTrade[] {
  const client = useQueryClient();
  const today = normalizeDay(useTodayKst());
  const enabled = accountRef !== null;
  const range = useMemo(() => [addDays(today, -OWN_TRADE_DAYS), addDays(today, -1)] as const, [today]);
  const past = useTradingExecutionHistory(accountRef, range, enabled);
  usePendingDaysBackfill({
    scopeKey: `${accountRef ?? ""}|${range.join("~")}`,
    enabled,
    pendingDays: past.data?.history.pendingDays ?? 0,
    isFetching: past.isFetching,
    isError: past.isError,
    refetch: past.refetch,
  });
  const todayQuery = useQuery({ ...orderExecutionsQuery(client, accountRef), enabled, refetchInterval: enabled ? TODAY_REFRESH_MS : false });
  const pastDays = past.data?.history.days;
  const todayExecutions = todayQuery.data?.executions;
  return useMemo(() => {
    if (!enabled) return NO_TRADES;
    return [...(pastDays ?? []).flatMap(({ day, executions }) => tradesOfDay(day, executions, code)), ...tradesOfDay(today, todayExecutions ?? [], code)];
  }, [enabled, pastDays, todayExecutions, today, code]);
}
