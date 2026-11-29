import { useSyncExternalStore } from "react";
import type { DrawingSurface } from "../../chart/drawings/DrawingSurface";
import type { DrawingTarget } from "../../chart/drawings/panelTarget";

const EMPTY_TARGETS: readonly DrawingTarget[] = [];
const NOOP_SUBSCRIBE = () => () => {};

export function useDrawingTargets(surface: DrawingSurface | undefined): readonly DrawingTarget[] {
  return useSyncExternalStore(
    surface ? (listener) => surface.onTargets(listener) : NOOP_SUBSCRIBE,
    () => surface?.drawingTargets() ?? EMPTY_TARGETS,
    () => surface?.drawingTargets() ?? EMPTY_TARGETS,
  );
}
