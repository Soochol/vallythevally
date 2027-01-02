import { infiniteQueryOptions, queryOptions, skipToken } from "@tanstack/react-query";
import { getJson } from "../api/http";
import { NETWORK_READ_RETRY } from "../api/retry";
import type { KstDate } from "../api/generated/KstDate";
import type { MoveReasonDirection } from "../api/generated/MoveReasonDirection";
import type { MoveReasonHistory } from "../api/generated/MoveReasonHistory";
import type { MoveReasonHistoryDay } from "../api/generated/MoveReasonHistoryDay";
import type { MoveReasonList } from "../api/generated/MoveReasonList";
import type { MoveReasons } from "../api/generated/MoveReasons";
import type { SymbolCode } from "../api/generated/SymbolCode";
import { addKstDays } from "../lib/kst";
import { refetchWhileMarketOpen } from "./marketOverview";

export const MOVE_REASON_REFRESH_MS = 60_000;
export const MOVE_REASON_HISTORY_PAGE_DAYS = 30;
const MOVE_REASON_HISTORY_STALE_MS = 30 * 60_000;

const historyPath = (symbol: SymbolCode, limit: number, before: KstDate | null) =>
  `/api/symbols/${encodeURIComponent(symbol)}/move-reasons/history?limit=${limit}${before === null ? "" : `&before=${before.replaceAll("-", "")}`}`;

export const nextMoveReasonHistoryPage = (page: MoveReasonHistory): KstDate | undefined =>
  page.days.length < MOVE_REASON_HISTORY_PAGE_DAYS ? undefined : page.days.at(-1)?.date;

export const moveReasonHistoryQuery = (symbol: SymbolCode, today: KstDate) =>
  infiniteQueryOptions({
    queryKey: ["move-reason-history", symbol, today],
    queryFn: ({ pageParam, signal }) => getJson<MoveReasonHistory>(historyPath(symbol, MOVE_REASON_HISTORY_PAGE_DAYS, pageParam), signal),
    initialPageParam: null as KstDate | null,
    getNextPageParam: nextMoveReasonHistoryPage,
    staleTime: Infinity,
    ...NETWORK_READ_RETRY,
  });

export const moveReasonsBeforeQuery = (symbol: SymbolCode, before: KstDate | null) =>
  queryOptions({
    queryKey: ["move-reasons-before", symbol, before],
    queryFn: async ({ signal }) => (await getJson<MoveReasonHistory>(historyPath(symbol, MOVE_REASON_HISTORY_PAGE_DAYS, before), signal)).days,
    staleTime: MOVE_REASON_HISTORY_STALE_MS,
    ...NETWORK_READ_RETRY,
  });

export const moveReasonDayQuery = (symbol: SymbolCode, date: KstDate | null) =>
  queryOptions({
    queryKey: ["move-reason-day", symbol, date],
    queryFn:
      date === null
        ? skipToken
        : async ({ signal }): Promise<MoveReasonHistoryDay | null> => {
            const { days } = await getJson<MoveReasonHistory>(historyPath(symbol, 1, addKstDays(date, 1)), signal);
            return days[0]?.date === date ? days[0] : null;
          },
    staleTime: Infinity,
    ...NETWORK_READ_RETRY,
  });

export const moveReasonQuery = (symbol: SymbolCode) =>
  queryOptions({
    queryKey: ["move-reason", symbol],
    queryFn: ({ signal }) => getJson<MoveReasons>(`/api/symbols/${encodeURIComponent(symbol)}/move-reason`, signal),
    staleTime: MOVE_REASON_REFRESH_MS,
    refetchInterval: refetchWhileMarketOpen(MOVE_REASON_REFRESH_MS),
  });

const THEME_REASON_LIMIT = 300;

export const newsReasonListQuery = (direction: MoveReasonDirection) =>
  queryOptions({
    queryKey: ["move-reasons", direction, "news"],
    queryFn: ({ signal }) => getJson<MoveReasonList>(`/api/move-reasons?direction=${direction}&kind=news&day=latest&limit=${THEME_REASON_LIMIT}`, signal),
    staleTime: MOVE_REASON_REFRESH_MS,
    refetchInterval: refetchWhileMarketOpen(MOVE_REASON_REFRESH_MS),
  });

export const moveReasonListQuery = (direction: MoveReasonDirection, limit: number) =>
  queryOptions({
    queryKey: ["move-reasons", direction, limit],
    queryFn: ({ signal }) =>
      getJson<MoveReasonList>(
        `/api/move-reasons?direction=${encodeURIComponent(direction)}&limit=${encodeURIComponent(String(limit))}`,
        signal,
      ),
    staleTime: MOVE_REASON_REFRESH_MS,
    refetchInterval: refetchWhileMarketOpen(MOVE_REASON_REFRESH_MS),
  });
