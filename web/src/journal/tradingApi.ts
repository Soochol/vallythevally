import { queryOptions, type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ExecutionForensics } from "../api/generated/ExecutionForensics";
import type { TradingExecution } from "../api/generated/TradingExecution";
import type { TradingExecutions } from "../api/generated/TradingExecutions";
import { isConnectionLost } from "../orders/connectionLost";
import { ordersRuntime } from "../orders/start";
import { isPublicMode } from "../api/serverMode";
import { ApiRequestError } from "../api/http";
import { NETWORK_READ_RETRY, retryDelay, shouldRetry } from "../api/retry";
import type { ExecutionHistory } from "../api/executionHistory";
import type { AskedDays } from "./publicHistory";

export const STALE_MS = 15_000;
export const GC_TIME_MS = 10 * 60 * 1000;

export const EXECUTION_FORENSICS_QUERY_KEY = ["trading", "executions", "forensics"] as const;
export const TRADING_EXECUTIONS_QUERY_KEY = ["trading", "executions"] as const;
export const TRADING_EXECUTION_HISTORY_QUERY_KEY = ["trading", "executions", "history"] as const;

const HISTORY_RETRY_DELAYS_MS = [1_100, 2_200, 4_400] as const;

export const HISTORY_READ_RETRY = {
  retry: (failures: number, error: Error): boolean => (isConnectionLost(error) ? failures < HISTORY_RETRY_DELAYS_MS.length : shouldRetry(failures, error)),
  retryDelay: (failures: number, error: Error): number => (isConnectionLost(error) ? HISTORY_RETRY_DELAYS_MS[failures]! : retryDelay(failures, error)),
};

export const notConnected = (): ApiRequestError =>
  new ApiRequestError("not_prepared", "지금 체결 내역을 받지 못합니다. 잠시 뒤 다시 시도하세요", { reason: "not_connected" });

export function fetchTradingExecutions(accountRef: string | null, _signal?: AbortSignal, _date?: string): Promise<TradingExecutions> {
  const runtime = ordersRuntime();
  if (runtime === null) return Promise.reject(notConnected());
  return runtime.orders.executions(accountRef);
}

export function tradingExecutionsQuery(accountRef: string | null, enabled: boolean, date?: string) {
  return queryOptions({
    queryKey: [...TRADING_EXECUTIONS_QUERY_KEY, accountRef ?? "", date ?? ""],
    queryFn: ({ signal }) => fetchTradingExecutions(accountRef, signal, date),
    enabled,
    staleTime: STALE_MS,
    gcTime: GC_TIME_MS,
  });
}

export async function fetchTradingExecutionHistory(
  accountRef: string | null,
  range: readonly [string, string] | null,
  signal?: AbortSignal,
  onPartial?: (partial: ExecutionHistory) => void,
  wantedDay?: () => string | null,
  asked?: AskedDays,
): Promise<ExecutionHistory> {
  if (!isPublicMode() && ordersRuntime() === null) throw notConnected();
  const { fetchPublicExecutionHistory } = await import("./publicHistory");
  return fetchPublicExecutionHistory(accountRef, range, signal, onPartial, wantedDay, asked);
}

export function tradingExecutionHistoryQuery(
  accountRef: string | null,
  range: readonly [string, string] | null,
  enabled: boolean,
  asked: AskedDays = "all",
) {
  return queryOptions({
    queryKey: [...TRADING_EXECUTION_HISTORY_QUERY_KEY, accountRef ?? "", range?.[0] ?? "all", range?.[1] ?? "all", asked === "all" ? "all" : (asked?.map((range) => range.join("~")).join(",") ?? "saved")],
    queryFn: ({ signal }) => fetchTradingExecutionHistory(accountRef, range, signal, undefined, undefined, asked),
    ...HISTORY_READ_RETRY,
    enabled,
    staleTime: STALE_MS,
    gcTime: GC_TIME_MS,
  });
}

function executionsSignature(executions: readonly TradingExecution[] | undefined): string {
  if (executions === undefined) return "";
  return executions.map((ex) => `${ex.orderNo}:${ex.code}:${ex.side}:${ex.price}:${ex.quantity}:${ex.time}`).join("|");
}

export async function fetchExecutionForensics(
  accountRef: string | null,
  date?: string,
  signal?: AbortSignal,
  executions?: readonly TradingExecution[],
  queryClient?: QueryClient,
): Promise<ExecutionForensics> {
  if (!isPublicMode() && ordersRuntime() === null) {
    return { date: date ?? "", account: accountRef ?? "", items: [] };
  }
  const { computePublicExecutionForensics } = await import("./publicForensics");
  return computePublicExecutionForensics(accountRef, date, executions ?? [], queryClient, signal);
}

export function executionForensicsQuery(
  accountRef: string | null,
  enabled: boolean,
  date?: string,
  executions?: readonly TradingExecution[],
  queryClient?: QueryClient,
) {
  return queryOptions({
    queryKey: [
      ...EXECUTION_FORENSICS_QUERY_KEY,
      accountRef ?? "",
      date ?? "",
      executionsSignature(executions),
    ],
    queryFn: ({ signal }) => fetchExecutionForensics(accountRef, date, signal, executions, queryClient),
    enabled,
    staleTime: STALE_MS,
    gcTime: GC_TIME_MS,
    ...NETWORK_READ_RETRY,
  });
}

export function useExecutionForensics(
  accountRef: string | null,
  enabled: boolean,
  date?: string,
  executions?: readonly TradingExecution[],
) {
  const queryClient = useQueryClient();
  return useQuery(executionForensicsQuery(accountRef, enabled, date, executions, queryClient));
}
