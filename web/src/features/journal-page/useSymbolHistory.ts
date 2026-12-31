import { useMemo } from "react";
import type { ExecutionHistory } from "../../api/executionHistory";
import type { RealizedDaySale } from "../../api/realizedSales";
import { useTradingExecutionHistory } from "../../journal/journalQueries";
import { realizedWindows, type DayRange } from "../../journal/realizedSales";
import { daysAroundSales, outside } from "./symbolHistory";
import { usePendingDaysBackfill } from "./usePendingDaysBackfill";
import { useRealizedSales } from "./useRealizedSales";

export type SymbolHistoryStatus = "whole" | "receiving" | "failed";

interface Source {
  readonly accountRef: string | null;
  readonly code: string | null;
  readonly enabled: boolean;
  readonly settled: boolean;
  readonly known: DayRange | null;
  readonly first: string;
  readonly today: string;
  readonly lookbackDays: number;
}

export interface SymbolHistory {
  readonly result: ExecutionHistory | undefined;
  readonly sales: readonly RealizedDaySale[];
  readonly soldDays: number;
  readonly status: SymbolHistoryStatus;
  readonly retry: () => void;
}

const NO_SALES: readonly RealizedDaySale[] = [];

export function useSymbolHistory({ accountRef, code, enabled, settled, known, first, today, lookbackDays }: Source): SymbolHistory {
  const active = enabled && code !== null;
  const whole = useMemo<DayRange>(() => [first, today], [first, today]);
  const windows = useMemo(() => (active ? realizedWindows(accountRef, whole, today) : []), [active, accountRef, whole, today]);
  const { data, failed } = useRealizedSales(accountRef, windows, active, today);
  const sales = windows.length === 0 ? NO_SALES : (data ?? NO_SALES);
  const soldDays = useMemo(() => [...new Set(sales.filter((sale) => sale.code === code).map(({ day }) => day))], [sales, code]);
  const asked = useMemo(() => {
    if (!active) return [];
    return windows.length === 0 ? (known === null ? [whole] : outside(whole, known)) : daysAroundSales(soldDays, lookbackDays, first, known);
  }, [active, windows.length, soldDays, lookbackDays, first, whole, known]);
  const wanted = active && asked.length > 0;
  const query = useTradingExecutionHistory(accountRef, whole, wanted && settled, undefined, asked);
  const result = wanted ? query.data : undefined;
  const stalled = usePendingDaysBackfill({
    scopeKey: `${accountRef ?? ""}|${asked.map((range) => range.join("~")).join(",")}`,
    enabled: wanted && settled,
    pendingDays: result?.history.pendingDays ?? 0,
    isFetching: query.isFetching,
    isError: query.isError,
    refetch: query.refetch,
  });
  const broken = active && (failed || (wanted && (stalled || query.isError)));
  const waiting = active && ((windows.length > 0 && data === undefined) || (wanted && (result === undefined || result.history.pendingDays > 0)));
  return {
    result,
    sales,
    soldDays: soldDays.length,
    status: broken ? "failed" : waiting ? "receiving" : "whole",
    retry: () => {
      if (wanted) void query.refetch();
    },
  };
}
