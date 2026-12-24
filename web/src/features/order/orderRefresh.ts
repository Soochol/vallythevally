import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { ApiRequestError } from "../../api/http";
import { isConnectionLost } from "../../orders/connectionLost";
import { accountQueryKey, commandsQueryKey, creditOrderableAccountQueryKey, orderableAccountQueryKey } from "./orderQueryKeys";

export const ORDER_REFRESH_SPACING_MS = 1_100;
export const ORDER_QUIET_MS = 2_000;
const READ_RETRY_DELAYS_MS = [1_100, 2_200, 4_400] as const;

export const isRateLimited = (error: unknown): boolean => error instanceof ApiRequestError && error.reason === "rate_limited";

export const ORDER_READ_RETRY = {
  retry: (failures: number, error: Error): boolean => failures < READ_RETRY_DELAYS_MS.length && (isRateLimited(error) || isConnectionLost(error)),
  retryDelay: (failures: number): number => READ_RETRY_DELAYS_MS[Math.min(failures, READ_RETRY_DELAYS_MS.length - 1)]!,
};

const QUIET_CONNECTION_FAILURES = 1;

interface RetryingRead {
  readonly fetchStatus: string;
  readonly isError: boolean;
  readonly failureCount: number;
  readonly failureReason: unknown;
}

export const isRetryShown = (query: RetryingRead): boolean =>
  query.fetchStatus !== "idle"
  && (isRateLimited(query.failureReason) || (!query.isError && query.failureCount > QUIET_CONNECTION_FAILURES && isConnectionLost(query.failureReason)));

interface Cooldown {
  readonly waiting: Map<string, QueryKey>;
}

const cooldowns = new WeakMap<QueryClient, Cooldown>();

function invalidate(client: QueryClient, queryKey: QueryKey): void {
  void client.invalidateQueries({ queryKey });
}

const covers = (wider: QueryKey, narrower: QueryKey): boolean =>
  wider.length < narrower.length && wider.every((part, index) => JSON.stringify(part) === JSON.stringify(narrower[index]));

function coolDown(client: QueryClient, cooldown: Cooldown): void {
  setTimeout(() => {
    if (cooldown.waiting.size === 0) {
      cooldowns.delete(client);
      return;
    }
    const keys = [...cooldown.waiting.values()];
    cooldown.waiting.clear();
    for (const key of keys.filter((candidate) => !keys.some((other) => covers(other, candidate)))) invalidate(client, key);
    coolDown(client, cooldown);
  }, ORDER_REFRESH_SPACING_MS);
}

function requestRefresh(client: QueryClient, queryKeys: readonly QueryKey[]): void {
  const cooling = cooldowns.get(client);
  if (cooling) {
    for (const queryKey of queryKeys) cooling.waiting.set(JSON.stringify(queryKey), queryKey);
    return;
  }
  const cooldown: Cooldown = { waiting: new Map() };
  cooldowns.set(client, cooldown);
  for (const queryKey of queryKeys) invalidate(client, queryKey);
  coolDown(client, cooldown);
}

const quietTimers = new WeakMap<QueryClient, Map<string, ReturnType<typeof setTimeout>>>();

export function refreshWhenQuiet(client: QueryClient, group: string, queryKeys: readonly QueryKey[]): void {
  const timers = quietTimers.get(client) ?? new Map<string, ReturnType<typeof setTimeout>>();
  quietTimers.set(client, timers);
  clearTimeout(timers.get(group));
  timers.set(group, setTimeout(() => {
    timers.delete(group);
    requestRefresh(client, queryKeys);
  }, ORDER_QUIET_MS));
}

export function refreshOrderQueries(client: QueryClient, queryKey: QueryKey): void {
  requestRefresh(client, [queryKey]);
}

export function refreshAfterQuiet(client: QueryClient, account: string): void {
  void client.invalidateQueries({ queryKey: commandsQueryKey(account) });
  refreshWhenQuiet(client, account, [accountQueryKey(account), orderableAccountQueryKey(account), creditOrderableAccountQueryKey(account)]);
}
