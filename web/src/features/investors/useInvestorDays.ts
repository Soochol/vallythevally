import { useInfiniteQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import type { InvestorDay } from "../../api/generated/InvestorDay";
import type { InvestorDayHistory } from "../../api/generated/InvestorDayHistory";
import type { InvestorUnit } from "../../api/generated/InvestorUnit";
import type { InvestorViewUnit } from "../../api/generated/InvestorViewUnit";
import type { KstDate } from "../../api/generated/KstDate";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { ApiRequestError } from "../../api/http";
import { fetchInvestorDays } from "../../api/investors";
import { kstIsoDate } from "../../lib/kst";
import { earliestHistoryDay } from "../../public-mode/sharedLimits";
import { useMarketSourceRevision } from "../../stores/kiwoomLink";
import { serverNow, useServerClock } from "../../stores/serverClock";
import { apiUnitOf } from "./columns";

export const CHUNK_CALENDAR_DAYS = 90;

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
  const oldestDay = lastPage.days[0]?.day ?? lastPage.from;
  const nextTo = shiftKstDate(oldestDay, -1);
  if (earliestDay !== null && nextTo < earliestDay) return undefined;
  const nextFrom = clampFromDate(shiftKstDate(nextTo, -CHUNK_CALENDAR_DAYS), earliestDay);
  if (nextFrom > nextTo) return undefined;
  return { from: nextFrom, to: nextTo };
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
): UseInvestorDaysResult {
  const serverTimeOrigin = useServerClock((s) => s.serverTimeOrigin);
  const nowMs = serverNow(serverTimeOrigin);
  const today = kstIsoDate(Math.floor(nowMs / 1000));
  const earliestDay = earliestHistoryDay(nowMs);
  const sourceRevision = useMarketSourceRevision();

  const [unsupportedRevision, setUnsupportedRevision] = useState<number | null>(null);
  const amountUnsupported = unsupportedRevision === sourceRevision;

  const effectiveViewUnit: InvestorViewUnit = amountUnsupported ? "shares" : viewUnit;
  const effectiveApiUnit = apiUnitOf(effectiveViewUnit);

  const initialParam = useMemo<DateChunkParam>(
    () => ({
      from: clampFromDate(shiftKstDate(today, -CHUNK_CALENDAR_DAYS), earliestDay),
      to: today,
    }),
    [today, earliestDay],
  );

  const query = useInfiniteQuery({
    queryKey: ["investor-days", code, effectiveApiUnit, today, sourceRevision],
    initialPageParam: initialParam,
    queryFn: ({ pageParam, signal }) =>
      fetchInvestorDays(code, pageParam.from, pageParam.to, effectiveApiUnit, signal),
    getNextPageParam: (lastPage) => nextChunkParam(lastPage, earliestDay),
    enabled,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    retry: false,
  });

  useEffect(() => {
    if (effectiveApiUnit === "amount" && isAmountUnsupportedError(query.error)) {
      setUnsupportedRevision(sourceRevision);
    }
  }, [effectiveApiUnit, query.error, sourceRevision]);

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
