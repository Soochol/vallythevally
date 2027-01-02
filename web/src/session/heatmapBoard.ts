import { type Query, queryOptions } from "@tanstack/react-query";
import type { HeatmapBoard } from "../api/generated/HeatmapBoard";
import type { HeatmapSource } from "../api/generated/HeatmapSource";
import type { HeatmapThemeOrder } from "../api/generated/HeatmapThemeOrder";
import type { Venue } from "../api/generated/Venue";
import { getJson } from "../api/http";
import { serverNow, useServerClock } from "../api/serverClock";
import { isPublicMode } from "../api/serverMode";
import { hasPollWindowRunSince, LAST_SESSION_SECOND } from "../lib/marketSession";
import { serverMarketClosedNow } from "../stores/marketClosed";
import { refetchWhileMarketOpen } from "./marketOverview";

export const HEATMAP_BOARD_REFRESH_MS = 30_000;
export const PUBLIC_HEATMAP_BOARD_REFRESH_MS = 5_000;
const PUBLIC_HEATMAP_POLL_END_SECOND = LAST_SESSION_SECOND + 120;

export const heatmapBoardRefreshMs = (publicMode: boolean): number => (publicMode ? PUBLIC_HEATMAP_BOARD_REFRESH_MS : HEATMAP_BOARD_REFRESH_MS);

function refetchOnReturn(query: Query<HeatmapBoard, Error, HeatmapBoard, readonly unknown[]>): "always" | false {
  const now = serverNow(useServerClock.getState().serverTimeOrigin);
  const receivedAt = query.state.dataUpdatedAt + (now - Date.now());
  const changed = hasPollWindowRunSince(Math.floor(receivedAt / 1000), Math.floor(now / 1000), serverMarketClosedNow(), PUBLIC_HEATMAP_POLL_END_SECOND);
  return changed ? "always" : false;
}

const heatmapBoardPath = (venue: Venue, order: HeatmapThemeOrder, source: HeatmapSource): string => {
  const base = `/api/heatmap/board?venue=${venue}&order=${order}`;
  switch (source) {
    case "kiwoom":
    case "recommended":
      return `${base}&source=${source}`;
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
    refetchInterval: refetchWhileMarketOpen(heatmapBoardRefreshMs(publicMode), publicMode ? PUBLIC_HEATMAP_POLL_END_SECOND : undefined),
    ...(publicMode && { refetchOnWindowFocus: refetchOnReturn }),
    placeholderData: (previous) => (previous?.source === source ? previous : undefined),
  });
