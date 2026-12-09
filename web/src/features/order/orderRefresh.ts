import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { ApiRequestError } from "../../api/http";

export const ORDER_REFRESH_SPACING_MS = 1_100;
export const ORDER_QUIET_MS = 2_000;
const RATE_LIMIT_RETRY_DELAYS_MS = [1_100, 2_200, 4_400] as const;

export const isRateLimited = (error: unknown): boolean => error instanceof ApiRequestError && error.reason === "rate_limited";

export const ORDER_READ_RETRY = {
  retry: (failures: number, error: Error): boolean => failures < RATE_LIMIT_RETRY_DELAYS_MS.length && isRateLimited(error),
  retryDelay: (failures: number): number => RATE_LIMIT_RETRY_DELAYS_MS[Math.min(failures, RATE_LIMIT_RETRY_DELAYS_MS.length - 1)]!,
};

export const isRetryingRateLimit = (query: { readonly fetchStatus: string; readonly failureReason: unknown }): boolean =>
  query.fetchStatus !== "idle" && isRateLimited(query.failureReason);

interface Cooldown {
  readonly waiting: Map<string, QueryKey>;
}

const cooldowns = new WeakMap<QueryClient, Cooldown>();

function invalidate(client: QueryClient, queryKey: QueryKey): void {
  void client.invalidateQueries({ queryKey });
}

function coolDown(client: QueryClient, cooldown: Cooldown): void {
  setTimeout(() => {
    if (cooldown.waiting.size === 0) {
      cooldowns.delete(client);
      return;
    }
    const keys = [...cooldown.waiting.values()];
    cooldown.waiting.clear();
    const widest = Math.min(...keys.map((key) => key.length));
    for (const key of keys.filter((candidate) => candidate.length === widest)) invalidate(client, key);
    coolDown(client, cooldown);
  }, ORDER_REFRESH_SPACING_MS);
}

interface QuietWait {
  timer: ReturnType<typeof setTimeout> | undefined;
  readonly keys: Map<string, QueryKey>;
}

const quietWaits = new WeakMap<QueryClient, Map<string, QuietWait>>();

export function refreshWhenQuiet(client: QueryClient, group: string, queryKeys: readonly QueryKey[]): void {
  const waits = quietWaits.get(client) ?? new Map<string, QuietWait>();
  quietWaits.set(client, waits);
  const wait = waits.get(group) ?? { timer: undefined, keys: new Map<string, QueryKey>() };
  waits.set(group, wait);
  clearTimeout(wait.timer);
  for (const queryKey of queryKeys) wait.keys.set(JSON.stringify(queryKey), queryKey);
  wait.timer = setTimeout(() => {
    waits.delete(group);
    for (const queryKey of wait.keys.values()) invalidate(client, queryKey);
  }, ORDER_QUIET_MS);
}

export function refreshOrderQueries(client: QueryClient, queryKey: QueryKey): void {
  const cooling = cooldowns.get(client);
  if (cooling) {
    cooling.waiting.set(JSON.stringify(queryKey), queryKey);
    return;
  }
  const cooldown: Cooldown = { waiting: new Map() };
  cooldowns.set(client, cooldown);
  invalidate(client, queryKey);
  coolDown(client, cooldown);
}
