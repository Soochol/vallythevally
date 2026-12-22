import type { WindowList } from "./dock/fit";
import { isLadderKind } from "./kinds";
import type { LayoutMode, PlacementRoom } from "./modes";
import type { Placement } from "./placement";
import { growPlacementAxis } from "./placementGrowth";

export type LadderHeightChange = { windows: WindowList; mode: LayoutMode; room: PlacementRoom };

export function growForLadderDensity(placement: Placement, change: LadderHeightChange): Placement {
  const targets = change.windows.filter(({ kind }) => isLadderKind(kind));
  return growPlacementAxis(placement, { ...change, dir: "column", targets }).placement;
}
