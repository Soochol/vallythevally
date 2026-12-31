import { useQueries, type UseQueryResult } from "@tanstack/react-query";
import { useMemo } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Venue } from "../../api/generated/Venue";
import type { WatchDayPage } from "../../api/generated/WatchDayPage";
import { fetchWatchDay, WATCH_DAY_CHUNK } from "../../api/watchDay";
import { isIndexCode } from "../../lib/symbol";
import { useUiStore } from "../../stores/ui";
import { NO_WATCH_DAY, type WatchDay, watchDayOf } from "./dayLine";

const REFRESH_MS = 60_000;

function joinPages(results: readonly UseQueryResult<WatchDayPage>[]): WatchDay {
  const pages = results.flatMap(({ data }) => data ?? []);
  const newest = pages.map((page) => page.date).filter((date) => date !== null).sort().at(-1);
  const current = pages.filter((page) => page.date === newest);
  return current.length === 0 ? NO_WATCH_DAY : watchDayOf(current.flatMap((page) => page.lines), current[0]!.cellMinutes);
}

export function useWatchDay(symbols: readonly SymbolCode[], enabled: boolean, only?: Venue): WatchDay {
  const preferred = useUiStore((s) => s.prefs.venue);
  const venue = only ?? preferred;
  const pages = useMemo(() => {
    const codes = [...new Set(symbols)].filter((code) => !isIndexCode(code)).sort();
    return Array.from({ length: Math.ceil(codes.length / WATCH_DAY_CHUNK) }, (_, at) => codes.slice(at * WATCH_DAY_CHUNK, (at + 1) * WATCH_DAY_CHUNK));
  }, [symbols]);
  return useQueries({
    queries: pages.map((codes) => ({
      queryKey: ["watch-day", venue, codes],
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchWatchDay(codes, venue, signal),
      enabled,
      staleTime: REFRESH_MS / 2,
      refetchInterval: REFRESH_MS,
      placeholderData: (previous: WatchDayPage | undefined) => previous,
    })),
    combine: joinPages,
  });
}
