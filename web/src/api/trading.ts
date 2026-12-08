import { queryOptions, type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import type { EntryContexts } from "./generated/EntryContexts";
import type { ExecutionForensics } from "./generated/ExecutionForensics";
import type { TradingExecution } from "./generated/TradingExecution";
import type { TradingExecutionHistory } from "./generated/TradingExecutionHistory";
import type { TradingExecutions } from "./generated/TradingExecutions";
import { gatewayRuntime } from "../gateway/start";
import { isPublicMode } from "../public-mode/serverMode";
import { ApiRequestError, getJson } from "./http";

export type PastCoverage = { readonly kind: "full" } | { readonly kind: "cut"; readonly before: string };

export interface ExecutionHistory {
  readonly history: TradingExecutionHistory;
  readonly past: PastCoverage;
}

export type BrokerPast = { readonly kind: "full" } | { readonly kind: "served_from" | "refused_day"; readonly day: string };

export interface BrokerExecutionHistory {
  readonly history: TradingExecutionHistory;
  readonly past: BrokerPast;
}

const STALE_MS = 15_000;
const GC_TIME_MS = 10 * 60 * 1000;

export const EXECUTION_FORENSICS_QUERY_KEY = ["trading", "executions", "forensics"] as const;
export const TRADING_EXECUTIONS_QUERY_KEY = ["trading", "executions"] as const;
export const TRADING_EXECUTION_HISTORY_QUERY_KEY = ["trading", "executions", "history"] as const;
export const ENTRY_CONTEXTS_QUERY_KEY = ["trading", "executions", "context"] as const;

export function fetchTradingExecutions(accountRef: string | null, signal?: AbortSignal, date?: string): Promise<TradingExecutions> {
  if (isPublicMode()) {
    const runtime = gatewayRuntime();
    if (runtime === null) {
      return Promise.reject(new ApiRequestError("not_prepared", "지금 체결 내역을 받지 못합니다. 잠시 뒤 다시 시도하세요", { reason: "not_connected" }));
    }
    return runtime.orders.executions(accountRef);
  }
  const params = new URLSearchParams();
  if (date !== undefined && date !== "") params.set("date", date);
  if (accountRef !== null && accountRef !== "") params.set("account", accountRef);
  const query = params.toString();
  return getJson<TradingExecutions>(`/api/trading/executions${query === "" ? "" : `?${query}`}`, signal);
}

export function tradingExecutionsQuery(accountRef: string | null, enabled: boolean, date?: string) {
  return queryOptions({
    queryKey: [...TRADING_EXECUTIONS_QUERY_KEY, accountRef ?? "", date ?? ""],
    queryFn: ({ signal }) => fetchTradingExecutions(accountRef, signal, date),
    enabled,
    staleTime: STALE_MS,
    gcTime: GC_TIME_MS,
    retry: false,
  });
}

export function useTradingExecutions(accountRef: string | null, enabled: boolean, date?: string) {
  return useQuery(tradingExecutionsQuery(accountRef, enabled, date));
}

export async function fetchTradingExecutionHistory(
  accountRef: string | null,
  range: readonly [string, string] | null,
  signal?: AbortSignal,
): Promise<ExecutionHistory> {
  if (isPublicMode() || gatewayRuntime() !== null) {
    const { fetchPublicExecutionHistory } = await import("../journal/publicHistory");
    return fetchPublicExecutionHistory(accountRef, range, signal);
  }
  const params = new URLSearchParams();
  if (range !== null) {
    params.set("from", range[0]);
    params.set("to", range[1]);
  }
  if (accountRef !== null && accountRef !== "") params.set("account", accountRef);
  const query = params.toString();
  return { history: await getJson<TradingExecutionHistory>(`/api/trading/executions/history${query === "" ? "" : `?${query}`}`, signal), past: { kind: "full" } };
}

export function tradingExecutionHistoryQuery(
  accountRef: string | null,
  range: readonly [string, string] | null,
  enabled: boolean,
) {
  return queryOptions({
    queryKey: [...TRADING_EXECUTION_HISTORY_QUERY_KEY, accountRef ?? "", range?.[0] ?? "all", range?.[1] ?? "all"],
    queryFn: ({ signal }) => fetchTradingExecutionHistory(accountRef, range, signal),
    enabled,
    staleTime: STALE_MS,
    gcTime: GC_TIME_MS,
    retry: false,
  });
}

export function useTradingExecutionHistory(
  accountRef: string | null,
  range: readonly [string, string] | null,
  enabled: boolean,
) {
  return useQuery(tradingExecutionHistoryQuery(accountRef, range, enabled));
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
  if (isPublicMode()) {
    const { computePublicExecutionForensics } = await import("../journal/publicForensics");
    return computePublicExecutionForensics(accountRef, date, executions ?? [], queryClient, signal);
  }
  const params = new URLSearchParams();
  if (date !== undefined && date !== "") params.set("date", date);
  if (accountRef !== null && accountRef !== "") params.set("account", accountRef);
  const query = params.toString();
  return getJson<ExecutionForensics>(`/api/trading/executions/forensics${query === "" ? "" : `?${query}`}`, signal);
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
      isPublicMode() ? executionsSignature(executions) : "",
    ],
    queryFn: ({ signal }) => fetchExecutionForensics(accountRef, date, signal, executions, queryClient),
    enabled,
    staleTime: STALE_MS,
    gcTime: GC_TIME_MS,
    retry: false,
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
  if (isPublicMode()) {
    const { fetchPublicEntryContexts } = await import("../journal/journalDocuments");
    return fetchPublicEntryContexts(accountRef, range, signal, fetch, queryClient);
  }
  const params = new URLSearchParams();
  if (range !== null) {
    params.set("from", range[0]);
    params.set("to", range[1]);
  }
  if (accountRef !== null && accountRef !== "") params.set("account", accountRef);
  const query = params.toString();
  return getJson<EntryContexts>(`/api/trading/executions/context${query === "" ? "" : `?${query}`}`, signal);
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
      retry: false,
      placeholderData: (previous) => previous,
    }),
  );
}
