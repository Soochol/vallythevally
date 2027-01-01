import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { kstDay } from "../lib/kst";
import { clockSec, secondOfKstDay } from "../lib/marketSession";
import { isIndexCode } from "../lib/symbol";
import { calendarWithToday, isTradingDay, type TradingCalendar } from "../lib/tradingCalendar";
import type { PreMarketCompare } from "./generated/PreMarketCompare";
import type { PreMarketDays } from "./generated/PreMarketDays";
import type { PreMarketSnapshot } from "./generated/PreMarketSnapshot";
import type { SymbolCode } from "./generated/SymbolCode";
import type { UnixSeconds } from "./generated/UnixSeconds";
import { getJson } from "./http";
import { serverNow, useServerClock } from "./serverClock";
import { useServerCalendarStore, useServerModeStore } from "./serverMode";

const STALE_MS = 30_000;
const GC_TIME_MS = 5 * 60 * 1000;
const LIVE_FLOW_POLL_MS = 5_000;
const DAYS_BOUNDARY_POLL_MS = 20_000;
const DAYS_POLL_START_SEC = clockSec(7, 55);
const DAYS_POLL_END_SEC = clockSec(9, 5);

export type { PreMarketCompare, PreMarketDays, PreMarketSnapshot };

export function isPreMarketDaysPollWindow(now: UnixSeconds, calendar: TradingCalendar): boolean {
  const second = secondOfKstDay(now);
  return second >= DAYS_POLL_START_SEC && second < DAYS_POLL_END_SEC && isTradingDay(kstDay(now), calendar);
}

const pollsDaysNow = (): boolean => {
  const now = Math.floor(serverNow(useServerClock.getState().serverTimeOrigin) / 1000);
  return isPreMarketDaysPollWindow(now, calendarWithToday(useServerCalendarStore.getState(), now, useServerModeStore.getState().marketClosedToday ?? undefined));
};

export function fetchPreMarketDays(symbol: SymbolCode, signal?: AbortSignal): Promise<PreMarketDays> {
  return getJson<PreMarketDays>(`/api/symbols/${encodeURIComponent(symbol)}/premarket/days`, signal);
}

export function fetchPreMarketCompare(symbol: SymbolCode, days?: readonly string[], signal?: AbortSignal): Promise<PreMarketCompare> {
  const qs = days && days.length > 0 ? `?days=${encodeURIComponent(days.join(","))}` : "";
  return getJson<PreMarketCompare>(`/api/symbols/${encodeURIComponent(symbol)}/premarket/compare${qs}`, signal);
}

export function usePreMarketDays(symbol: SymbolCode | null, enabled = true) {
  const active = enabled && symbol !== null && !isIndexCode(symbol);
  return useQuery({
    queryKey: ["premarket", "days", symbol],
    queryFn: ({ signal }) => fetchPreMarketDays(symbol!, signal),
    enabled: active,
    staleTime: STALE_MS,
    gcTime: GC_TIME_MS,
    refetchInterval: () => (active && pollsDaysNow() ? DAYS_BOUNDARY_POLL_MS : false),
  });
}

export function usePreMarketCompare(symbol: SymbolCode | null, days: readonly string[], enabled = true) {
  const active = enabled && symbol !== null && !isIndexCode(symbol) && days.length > 0;
  const pastDays = days.slice(0, -1);
  const todayDays = days.slice(-1);
  const pastActive = active && pastDays.length > 0;

  const past = useQuery({
    queryKey: ["premarket", "compare", symbol, "past", pastDays.join(",")],
    queryFn: ({ signal }) => fetchPreMarketCompare(symbol!, pastDays, signal),
    enabled: pastActive,
    staleTime: Infinity,
    gcTime: GC_TIME_MS,
    placeholderData: (previousData, previousQuery) =>
      previousQuery?.queryKey[2] === symbol ? previousData : undefined,
  });
  const today = useQuery({
    queryKey: ["premarket", "compare", symbol, "today", todayDays.join(",")],
    queryFn: ({ signal }) => fetchPreMarketCompare(symbol!, todayDays, signal),
    enabled: active,
    staleTime: STALE_MS,
    gcTime: GC_TIME_MS,
    placeholderData: (previousData, previousQuery) =>
      previousQuery?.queryKey[2] === symbol ? previousData : undefined,
    refetchInterval: (query) =>
      active && query.state.data?.series.some((s) => s.source === "flow") ? LIVE_FLOW_POLL_MS : false,
  });

  const pastData = past.data;
  const todayData = today.data;
  const data = useMemo<PreMarketCompare | undefined>(() => {
    if (todayData === undefined || (pastActive && pastData === undefined)) return undefined;
    return { symbol: todayData.symbol, series: [...(pastActive ? pastData!.series : []), ...todayData.series] };
  }, [pastActive, pastData, todayData]);

  const { refetch: refetchPast } = past;
  const { refetch: refetchToday } = today;
  const pastFailed = past.isError;
  const refetch = useCallback(async () => {
    await Promise.all([pastActive && pastFailed ? refetchPast() : null, refetchToday()]);
  }, [pastActive, pastFailed, refetchPast, refetchToday]);

  return {
    data,
    error: past.error ?? today.error,
    isLoading: past.isLoading || today.isLoading,
    isFetching: past.isFetching || today.isFetching,
    isPlaceholderData: past.isPlaceholderData || today.isPlaceholderData,
    refetch,
  };
}
