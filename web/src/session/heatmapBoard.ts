import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import type { HeatmapBoard } from "../api/generated/HeatmapBoard";
import type { HeatmapThemeOrder } from "../api/generated/HeatmapThemeOrder";
import type { Venue } from "../api/generated/Venue";
import { getJson } from "../api/http";
import { isPublicMode } from "../api/serverMode";
import { refetchWhileMarketOpen } from "./marketOverview";

export const HEATMAP_BOARD_REFRESH_MS = 30_000;

export const heatmapBoardQuery = (venue: Venue, order: HeatmapThemeOrder, publicMode = isPublicMode()) =>
  queryOptions({
    queryKey: ["heatmap-board", venue, order],
    queryFn: ({ signal }) => getJson<HeatmapBoard>(`/api/heatmap/board?venue=${venue}&order=${order}`, signal),
    refetchInterval: publicMode ? false : refetchWhileMarketOpen(HEATMAP_BOARD_REFRESH_MS),
    placeholderData: keepPreviousData,
  });
