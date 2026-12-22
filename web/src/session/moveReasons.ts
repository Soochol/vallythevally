import { queryOptions } from "@tanstack/react-query";
import { getJson } from "../api/http";
import type { MoveReasonDirection } from "../api/generated/MoveReasonDirection";
import type { MoveReasonList } from "../api/generated/MoveReasonList";
import type { MoveReasons } from "../api/generated/MoveReasons";
import type { SymbolCode } from "../api/generated/SymbolCode";
import { refetchWhileMarketOpen } from "./marketOverview";

export const MOVE_REASON_REFRESH_MS = 60_000;

export const moveReasonQuery = (symbol: SymbolCode) =>
  queryOptions({
    queryKey: ["move-reason", symbol],
    queryFn: ({ signal }) => getJson<MoveReasons>(`/api/symbols/${encodeURIComponent(symbol)}/move-reason`, signal),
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
