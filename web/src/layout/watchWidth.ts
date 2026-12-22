import type { WindowList } from "./dock/fit";
import type { WindowId } from "./kinds";
import type { LayoutMode, PlacementRoom } from "./modes";
import type { Placement } from "./placement";
import { growPlacementAxis, type PlacementGrowthResult } from "./placementGrowth";

export type WatchWidthChange = {
  windows: WindowList;
  targetIds?: ReadonlySet<WindowId>;
  mode: LayoutMode;
  room: PlacementRoom;
};

export type WatchWidthResult = PlacementGrowthResult;

export function growForWatchWidth(placement: Placement, change: WatchWidthChange): WatchWidthResult {
  const targets = change.windows.filter(
    (window) => window.kind === "watchlist" && window.minWidth !== undefined && (!change.targetIds || change.targetIds.has(window.id)),
  );
  return growPlacementAxis(placement, {
    dir: "row",
    targets,
    windows: change.windows,
    mode: change.mode,
    room: change.room,
  });
}
