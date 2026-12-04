import { type InfiniteData, useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import type { InvestorDay } from "../../api/generated/InvestorDay";
import type { InvestorDayHistory } from "../../api/generated/InvestorDayHistory";
import type { InvestorUnit } from "../../api/generated/InvestorUnit";
import type { InvestorViewUnit } from "../../api/generated/InvestorViewUnit";
import type { KstDate } from "../../api/generated/KstDate";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { ApiRequestError } from "../../api/http";
import { fetchInvestorDays } from "../../api/investors";
import { KST_OFFSET_SECONDS, kstIsoDate } from "../../lib/kst";
import { earliestHistoryDay } from "../../public-mode/sharedLimits";
import { useMarketSourceRevision } from "../../stores/kiwoomLink";
import { serverNow, useServerClock } from "../../stores/serverClock";
import { apiUnitOf } from "./columns";

export const CHUNK_CALENDAR_DAYS = 90;
export const INTRADAY_POLL_MS = 60_000;

export interface DateChunkParam {
  readonly from: KstDate;
  readonly to: KstDate;
}

export type HistoryEndReason =
  | { readonly kind: "none" }
  | { readonly kind: "kiwoom_starts_later"; readonly firstDay: KstDate }
  | { readonly kind: "public_limit"; readonly earliestDay: KstDate };

export function shiftKstDate(isoDate: KstDate, deltaDays: number): KstDate {
  const [y, m, d] = isoDate.split("-").map(Number);
  const utc = Date.UTC(y!, m! - 1, d! + deltaDays);
  return new Date(utc).toISOString().slice(0, 10);
}

export function isKstIntraday(nowMs: number): boolean {
  const kst = new Date(nowMs + KST_OFFSET_SECONDS * 1000);
  const dow = kst.getUTCDay();
  if (dow === 0 || dow === 6) return false;
  const minutes = kst.getUTCHours() * 60 + kst.getUTCMinutes();
  return minutes >= 9 * 60 && minutes < 15 * 60 + 30;
}

export function clampFromDate(from: KstDate, earliestDay: KstDate | null): KstDate {
  if (earliestDay !== null && from < earliestDay) return earliestDay;
  return from;
}

export function nextChunkParam(
  lastPage: InvestorDayHistory,
  earliestDay: KstDate | null,
): DateChunkParam | undefined {
  if (lastPage.coverage.kind === "kiwoom_starts_later") return undefined;
  if (lastPage.days.length === 0 && lastPage.coverage.kind === "no_readable_dates") return undefined;
  if (earliestDay !== null && lastPage.from <= earliestDay) return undefined;
  const oldestBoundary =
    lastPage.days[0] !== undefined && lastPage.days[0].day < lastPage.from
      ? lastPage.days[0].day
      : lastPage.from;
  const nextTo = shiftKstDate(oldestBoundary, -1);
  if (earliestDay !== null && nextTo < earliestDay) return undefined;
  const nextFrom = clampFromDate(shiftKstDate(nextTo, -CHUNK_CALENDAR_DAYS), earliestDay);
  if (nextFrom > nextTo) return undefined;
  return { from: nextFrom, to: nextTo };
}

export function applyTodaySnapshot(
  current: InfiniteData<InvestorDayHistory, DateChunkParam> | undefined,
  snapshot: InvestorDayHistory,
  today: KstDate,
): InfiniteData<InvestorDayHistory, DateChunkParam> | undefined {
  if (!current || current.pages.length === 0) return current;
  const firstPage = current.pages[0]!;
  const todayRow = snapshot.days.find((d) => d.day === today);
  const nextDays = todayRow
    ? [...firstPage.days.filter((d) => d.day !== today), todayRow].sort((a, b) =>
        a.day.localeCompare(b.day),
      )
    : firstPage.days;
  const todayEstimated = snapshot.estimatedDays?.includes(today) ?? false;
  const baseEstimated = (firstPage.estimatedDays ?? []).filter((d) => d !== today);
  const nextEstimated = todayEstimated ? [...baseEstimated, today] : baseEstimated;
  const updatedFirst: InvestorDayHistory = {
    ...firstPage,
    days: nextDays,
    ...(nextEstimated.length > 0 ? { estimatedDays: nextEstimated } : { estimatedDays: undefined }),
  };
  return {
    ...current,
    pages: [updatedFirst, ...current.pages.slice(1)],
  };
}

export function mergePagesDesc(pages: readonly InvestorDayHistory[]): {
  readonly rows: readonly InvestorDay[];
  readonly estimatedDays: ReadonlySet<KstDate>;
  readonly kiwoomFirstDay: KstDate | null;
} {
  const byDay = new Map<KstDate, InvestorDay>();
  const estimatedDays = new Set<KstDate>();
  let kiwoomFirstDay: KstDate | null = null;
  for (let i = pages.length - 1; i >= 0; i -= 1) {
    const page = pages[i]!;
    for (const day of page.days) byDay.set(day.day, day);
    if (page.estimatedDays) {
      for (const day of page.estimatedDays) estimatedDays.add(day);
    }
    if (page.coverage.kind === "kiwoom_starts_later") {
      const candidate = page.coverage.firstDay;
      if (kiwoomFirstDay === null || candidate < kiwoomFirstDay) {
        kiwoomFirstDay = candidate;
      }
    }
  }
  const rows = [...byDay.values()].sort((a, b) => b.day.localeCompare(a.day));
  return { rows, estimatedDays, kiwoomFirstDay };
}

export function isAmountUnsupportedError(error: unknown): boolean {
  return (
    error instanceof ApiRequestError &&
    error.code === "bad_request" &&
    error.reason === "unsupported_by_source"
  );
}

function useDocumentVisible(): boolean {
  const [visible, setVisible] = useState(
    () => typeof document === "undefined" || document.visibilityState !== "hidden",
  );
  useEffect(() => {
    if (typeof document === "undefined") return;
    const onVisibilityChange = () => setVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, []);
  return visible;
}

export interface UseInvestorDaysResult {
  readonly rows: readonly InvestorDay[];
  readonly estimatedDays: ReadonlySet<KstDate>;
  readonly effectiveViewUnit: InvestorViewUnit;
  readonly effectiveApiUnit: InvestorUnit;
  readonly amountUnsupported: boolean;
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly error: unknown;
  readonly hasNextPage: boolean;
  readonly isFetchingNextPage: boolean;
  readonly endReason: HistoryEndReason;
  readonly today: KstDate;
  readonly fetchNextPage: () => void;
  readonly refetch: () => void;
}

export function useInvestorDays(
  code: SymbolCode,
  viewUnit: InvestorViewUnit,
  enabled: boolean,
  windowVisible: boolean,
): UseInvestorDaysResult {
  const queryClient = useQueryClient();
  const tabVisible = useDocumentVisible();
  const serverTimeOrigin = useServerClock((s) => s.serverTimeOrigin);
  const nowMs = serverNow(serverTimeOrigin);
  const today = kstIsoDate(Math.floor(nowMs / 1000));
  const earliestDay = earliestHistoryDay(nowMs);
  const sourceRevision = useMarketSourceRevision();

  const [unsupportedRevision, setUnsupportedRevision] = useState<number | null>(null);
  const amountUnsupported = unsupportedRevision === sourceRevision;

  const effectiveViewUnit: InvestorViewUnit = amountUnsupported ? "shares" : viewUnit;
  const effectiveApiUnit = apiUnitOf(effectiveViewUnit);
  const queryKey = useMemo(
    () => ["investor-days", code, effectiveApiUnit, today, sourceRevision] as const,
    [code, effectiveApiUnit, today, sourceRevision],
  );

  const initialParam = useMemo<DateChunkParam>(
    () => ({
      from: clampFromDate(shiftKstDate(today, -CHUNK_CALENDAR_DAYS), earliestDay),
      to: today,
    }),
    [today, earliestDay],
  );

  const query = useInfiniteQuery({
    queryKey,
    initialPageParam: initialParam,
    queryFn: ({ pageParam, signal }) =>
      fetchInvestorDays(code, pageParam.from, pageParam.to, effectiveApiUnit, signal),
    getNextPageParam: (lastPage) => nextChunkParam(lastPage, earliestDay),
    enabled: enabled && windowVisible,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    retry: false,
  });

  useEffect(() => {
    if (effectiveApiUnit === "amount" && isAmountUnsupportedError(query.error)) {
      setUnsupportedRevision(sourceRevision);
    }
  }, [effectiveApiUnit, query.error, sourceRevision]);

  const hasInitialPages = (query.data?.pages.length ?? 0) > 0;
  const pollActive = enabled && windowVisible && tabVisible && hasInitialPages;

  useEffect(() => {
    if (!pollActive) return;
    let activeController: AbortController | null = null;
    const pollToday = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      const currentNow = serverNow(useServerClock.getState().serverTimeOrigin);
      if (!isKstIntraday(currentNow)) return;
      if (kstIsoDate(Math.floor(currentNow / 1000)) !== today) return;
      activeController?.abort();
      const controller = new AbortController();
      activeController = controller;
      void fetchInvestorDays(code, today, today, effectiveApiUnit, controller.signal)
        .then((snapshot) => {
          if (controller.signal.aborted) return;
          queryClient.setQueryData<InfiniteData<InvestorDayHistory, DateChunkParam>>(
            queryKey,
            (prev) => applyTodaySnapshot(prev, snapshot, today),
          );
        })
        .catch(() => {});
    };
    const timer = setInterval(pollToday, INTRADAY_POLL_MS);
    return () => {
      clearInterval(timer);
      activeController?.abort();
    };
  }, [pollActive, code, today, effectiveApiUnit, queryClient, queryKey]);

  const merged = useMemo(
    () => mergePagesDesc(query.data?.pages ?? []),
    [query.data?.pages],
  );

  const endReason = useMemo<HistoryEndReason>(() => {
    if (merged.kiwoomFirstDay !== null) {
      return { kind: "kiwoom_starts_later", firstDay: merged.kiwoomFirstDay };
    }
    const pages = query.data?.pages;
    if (
      pages &&
      pages.length > 0 &&
      !query.hasNextPage &&
      earliestDay !== null
    ) {
      const last = pages[pages.length - 1]!;
      const oldestDay = last.days[0]?.day ?? last.from;
      if (shiftKstDate(oldestDay, -1) < earliestDay || last.from <= earliestDay) {
        return { kind: "public_limit", earliestDay };
      }
    }
    return { kind: "none" };
  }, [merged.kiwoomFirstDay, query.data?.pages, query.hasNextPage, earliestDay]);

  const fallingBack = effectiveApiUnit === "amount" && isAmountUnsupportedError(query.error);

  return {
    rows: merged.rows,
    estimatedDays: merged.estimatedDays,
    effectiveViewUnit,
    effectiveApiUnit,
    amountUnsupported,
    isPending: query.isPending || fallingBack,
    isError: query.isError && !fallingBack,
    error: query.error,
    hasNextPage: query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    endReason,
    today,
    fetchNextPage: () => {
      if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
    },
    refetch: () => {
      void query.refetch();
    },
  };
}
