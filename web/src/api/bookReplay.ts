import { useQuery } from "@tanstack/react-query";
import { isIndexCode } from "../lib/symbol";
import type { BookReplayAccess } from "./generated/BookReplayAccess";
import type { BookReplayDay } from "./generated/BookReplayDay";
import type { BookReplayDays } from "./generated/BookReplayDays";
import type { BookReplayMeta } from "./generated/BookReplayMeta";
import type { BookReplayProgramDay } from "./generated/BookReplayProgramDay";
import type { BookReplayTradesDay } from "./generated/BookReplayTradesDay";
import type { SymbolCode } from "./generated/SymbolCode";
import { getJson } from "./http";

const GC_TIME_MS = 5 * 60 * 1000;
const DAYS_STALE_MS = 60_000;
const DAYS_REFETCH_MS = 60_000;
export const TODAY_REFETCH_MS = 20_000;

function accessQueryOptions(enabled: boolean) {
  return {
    queryKey: ["book-replay", "access"] as const,
    queryFn: ({ signal }: { readonly signal: AbortSignal }) => getJson<BookReplayAccess>("/api/book-replay/access", signal),
    enabled,
    staleTime: Infinity,
    gcTime: GC_TIME_MS,
    retry: false,
  };
}

export function useBookReplayAccess() {
  return useQuery(accessQueryOptions(true));
}

export function useBookReplayAvailable(enabled: boolean): boolean {
  const { data } = useQuery({
    ...accessQueryOptions(enabled),
    select: (access) => (enabled && access.available ? true : undefined),
    notifyOnChangeProps: ["data"],
  });
  return enabled && data === true;
}

export function useBookReplayLockAvailable(enabled: boolean): boolean {
  const { data } = useQuery({
    ...accessQueryOptions(enabled),
    select: (access) => access.available,
    notifyOnChangeProps: ["data"],
  });
  return enabled && data !== false;
}

export const bookReplayAvailable = (access: ReturnType<typeof useBookReplayAccess>): boolean => access.data?.available === true;

export function useBookReplayDay(
  code: SymbolCode,
  date: string | null,
  options: { readonly enabled: boolean; readonly isToday?: boolean; readonly minCollectedUpdatedAt?: number },
) {
  const minCollectedUpdatedAt = options.minCollectedUpdatedAt;
  return useQuery({
    queryKey: ["book-replay", "day", code, date],
    queryFn: ({ signal }) => getJson<BookReplayDay>(`/api/symbols/${encodeURIComponent(code)}/book-replay?date=${date}`, signal),
    enabled: options.enabled && date !== null,
    staleTime: (query) => {
      if (
        minCollectedUpdatedAt !== undefined
        && query.state.data !== undefined
        && query.state.data.coverage !== "collected"
        && query.state.dataUpdatedAt < minCollectedUpdatedAt
      ) {
        return 0;
      }
      return options.isToday ? TODAY_REFETCH_MS : Infinity;
    },
    gcTime: GC_TIME_MS,
    retry: false,
  });
}

export function bookReplaySpanUrl(code: SymbolCode, date: string, startMinute: number): string {
  return `/api/symbols/${encodeURIComponent(code)}/book-replay/span?date=${encodeURIComponent(date)}&startMinute=${startMinute}`;
}

export function useBookReplayMeta(code: SymbolCode, date: string | null, options: { readonly enabled: boolean; readonly isToday?: boolean }) {
  return useQuery({
    queryKey: ["book-replay", "meta", code, date],
    queryFn: ({ signal }) => getJson<BookReplayMeta>(`/api/symbols/${encodeURIComponent(code)}/book-replay/meta?date=${date}`, signal),
    enabled: options.enabled && date !== null,
    staleTime: options.isToday ? TODAY_REFETCH_MS : Infinity,
    gcTime: GC_TIME_MS,
    retry: false,
  });
}

export function useBookReplayDays(code: SymbolCode, enabled: boolean) {
  const active = enabled && !isIndexCode(code);
  return useQuery({
    queryKey: ["book-replay", "days", code],
    queryFn: ({ signal }) => getJson<BookReplayDays>(`/api/symbols/${encodeURIComponent(code)}/book-replay/days`, signal),
    enabled: active,
    staleTime: DAYS_STALE_MS,
    refetchInterval: active ? DAYS_REFETCH_MS : false,
    gcTime: GC_TIME_MS,
    retry: false,
  });
}

export function useBookReplayTradesDay(
  code: SymbolCode,
  date: string | null,
  options: { readonly enabled: boolean; readonly isToday?: boolean },
) {
  return useQuery({
    queryKey: ["book-replay", "trades-day", code, date] as const,
    queryFn: ({ signal }) =>
      getJson<BookReplayTradesDay>(`/api/symbols/${encodeURIComponent(code)}/book-replay/trades-day?date=${date}`, signal),
    enabled: options.enabled && date !== null,
    staleTime: options.isToday ? TODAY_REFETCH_MS : Infinity,
    gcTime: GC_TIME_MS,
    retry: false,
  });
}

export function useBookReplayProgramDay(
  code: SymbolCode,
  date: string | null,
  options: { readonly enabled: boolean; readonly isToday?: boolean },
) {
  return useQuery({
    queryKey: ["book-replay", "program", code, date] as const,
    queryFn: ({ signal }) =>
      getJson<BookReplayProgramDay>(`/api/symbols/${encodeURIComponent(code)}/book-replay/program?date=${date}`, signal),
    enabled: options.enabled && date !== null,
    placeholderData: (prev) => (prev && prev.symbol === code && prev.date === date ? prev : undefined),
    staleTime: options.isToday ? TODAY_REFETCH_MS : Infinity,
    gcTime: GC_TIME_MS,
    retry: false,
  });
}
