import { queryOptions, type QueryClient, useQueries, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import type { EntryContexts } from "../api/generated/EntryContexts";
import type { ExecutionForensics } from "../api/generated/ExecutionForensics";
import type { TradingExecution } from "../api/generated/TradingExecution";
import type { TradingExecutions } from "../api/generated/TradingExecutions";
import { isConnectionLost } from "../orders/connectionLost";
import { ordersRuntime } from "../orders/start";
import { isPublicMode } from "../api/serverMode";
import { ApiRequestError } from "../api/http";
import { NETWORK_READ_RETRY, retryDelay, shouldRetry } from "../api/retry";
import type { ExecutionHistory } from "../api/executionHistory";
import type { RealizedDaySale } from "../api/realizedSales";
import type { AskedDays } from "./publicHistory";
import type { DayRange } from "./realizedSales";

const STALE_MS = 15_000;
const GC_TIME_MS = 10 * 60 * 1000;

export const EXECUTION_FORENSICS_QUERY_KEY = ["trading", "executions", "forensics"] as const;
export const TRADING_EXECUTIONS_QUERY_KEY = ["trading", "executions"] as const;
export const TRADING_EXECUTION_HISTORY_QUERY_KEY = ["trading", "executions", "history"] as const;
export const REALIZED_SALES_QUERY_KEY = ["trading", "executions", "realized"] as const;
export const ENTRY_CONTEXTS_QUERY_KEY = ["trading", "executions", "context"] as const;

const HISTORY_RETRY_DELAYS_MS = [1_100, 2_200, 4_400] as const;

const HISTORY_READ_RETRY = {
  retry: (failures: number, error: Error): boolean => (isConnectionLost(error) ? failures < HISTORY_RETRY_DELAYS_MS.length : shouldRetry(failures, error)),
  retryDelay: (failures: number, error: Error): number => (isConnectionLost(error) ? HISTORY_RETRY_DELAYS_MS[failures]! : retryDelay(failures, error)),
};

const notConnected = (): ApiRequestError =>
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
    queryKey: [...TRADING_EXECUTION_HISTORY_QUERY_KEY, accountRef ?? "", range?.[0] ?? "all", range?.[1] ?? "all", asked === "all" ? "all" : (asked?.join("~") ?? "saved")],
    queryFn: ({ signal }) => fetchTradingExecutionHistory(accountRef, range, signal, undefined, undefined, asked),
    ...HISTORY_READ_RETRY,
    enabled,
    staleTime: STALE_MS,
    gcTime: GC_TIME_MS,
  });
}

export function useTradingExecutionHistory(
  accountRef: string | null,
  range: readonly [string, string] | null,
  enabled: boolean,
  wantedDay?: () => string | null,
  asked: AskedDays = "all",
) {
  const query = tradingExecutionHistoryQuery(accountRef, range, enabled, asked);
  return useQuery({
    ...query,
    queryFn: ({ client, signal }) =>
      fetchTradingExecutionHistory(accountRef, range, signal, (partial) => {
        const shown = client.getQueryData(query.queryKey);
        if (shown === undefined || shown.history.pendingDays > 0) client.setQueryData(query.queryKey, partial);
      }, wantedDay, asked),
  });
}

async function fetchRealizedSales(accountRef: string | null, range: readonly [string, string]): Promise<readonly RealizedDaySale[]> {
  const runtime = ordersRuntime();
  if (runtime === null) throw notConnected();
  return runtime.orders.realizedSales(accountRef, range);
}

function combineRealizedSales(windows: readonly UseQueryResult<readonly RealizedDaySale[]>[]) {
  const received = windows.length > 0 && windows.every((window) => window.data !== undefined);
  return {
    data: received ? windows.flatMap((window) => window.data!) : undefined,
    failed: !received && windows.some((window) => window.isError),
  };
}

export function useRealizedSales(accountRef: string | null, windows: readonly DayRange[], enabled: boolean, today: string) {
  return useQueries({
    queries: windows.map((window) =>
      queryOptions({
        queryKey: [...REALIZED_SALES_QUERY_KEY, accountRef ?? "", window[0], window[1]],
        queryFn: () => fetchRealizedSales(accountRef, window),
        ...HISTORY_READ_RETRY,
        enabled,
        staleTime: window[1] < today ? GC_TIME_MS : STALE_MS,
        gcTime: GC_TIME_MS,
      }),
    ),
    combine: combineRealizedSales,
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

export async function fetchEntryContexts(
  accountRef: string | null,
  range: readonly [string, string] | null,
  signal?: AbortSignal,
  queryClient?: QueryClient,
): Promise<EntryContexts> {
  if (!isPublicMode() && ordersRuntime() === null) {
    return { accountRef: accountRef ?? "", from: range?.[0] ?? "", to: range?.[1] ?? "", items: [], pendingDays: 0 };
  }
  const { fetchPublicEntryContexts } = await import("./journalDocuments");
  return fetchPublicEntryContexts(accountRef, range, signal, undefined, queryClient);
}

export function useEntryContexts(
  accountRef: string | null,
  range: readonly [string, string] | null,
  historyStamp: number,
  enabled: boolean,
) {
  const queryClient = useQueryClient();
  return useQuery(
    queryOptions({
      queryKey: [...ENTRY_CONTEXTS_QUERY_KEY, accountRef ?? "", range?.[0] ?? "all", range?.[1] ?? "all", historyStamp],
      queryFn: ({ signal }) => fetchEntryContexts(accountRef, range, signal, queryClient),
      enabled,
      staleTime: STALE_MS,
      gcTime: GC_TIME_MS,
      ...NETWORK_READ_RETRY,
      placeholderData: (previous) => previous,
    }),
  );
}
