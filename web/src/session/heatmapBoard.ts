import { queryOptions } from "@tanstack/react-query";
import type { HeatmapBoard } from "../api/generated/HeatmapBoard";
import type { HeatmapSource } from "../api/generated/HeatmapSource";
import type { HeatmapThemeOrder } from "../api/generated/HeatmapThemeOrder";
import type { Venue } from "../api/generated/Venue";
import { getJson } from "../api/http";
import { isPublicMode } from "../api/serverMode";
import { refetchWhileMarketOpen } from "./marketOverview";

export const HEATMAP_BOARD_REFRESH_MS = 30_000;

const heatmapBoardPath = (venue: Venue, order: HeatmapThemeOrder, source: HeatmapSource): string => {
  const base = `/api/heatmap/board?venue=${venue}&order=${order}`;
  switch (source) {
    case "kiwoom":
      return `${base}&source=kiwoom`;
    case "mine":
      return base;
    default: {
      const _exhaustive: never = source;
      return _exhaustive;
    }
  }
};

export const heatmapBoardQuery = (
  venue: Venue,
  order: HeatmapThemeOrder,
  publicMode = isPublicMode(),
  source: HeatmapSource = "mine",
) =>
  queryOptions({
    queryKey: ["heatmap-board", venue, order, source],
    queryFn: ({ signal }) => getJson<HeatmapBoard>(heatmapBoardPath(venue, order, source), signal),
    refetchInterval: publicMode ? false : refetchWhileMarketOpen(HEATMAP_BOARD_REFRESH_MS),
    placeholderData: (previous) => (previous?.source === source ? previous : undefined),
  });
