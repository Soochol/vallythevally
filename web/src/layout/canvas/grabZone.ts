import type { Rect } from "../placement";
import type { Axis } from "./geometry";
import { HANDLE_SIDES, type Offset, type ResizeHandle, type Side } from "./snap";

export type EdgeZone = "shared" | "window";

const SHARED_FROM: Readonly<Record<EdgeZone | "none", number>> = { none: -1, shared: -3, window: 1 };

export function singleSide(handle: ResizeHandle): { axis: Axis; side: Side } | null {
  const { x, y } = HANDLE_SIDES[handle];
  if (x !== null && y !== null) return null;
  return x !== null ? { axis: "x", side: x } : { axis: "y", side: y! };
}

export function edgeZoneAt(rect: Rect, handle: ResizeHandle, at: Offset, was: EdgeZone | null): EdgeZone {
  const single = singleSide(handle);
  if (!single) return "shared";
  const start = rect[single.axis];
  const outside = single.side === "start" ? start - at[single.axis] : at[single.axis] - start - (single.axis === "x" ? rect.w : rect.h);
  return outside >= SHARED_FROM[was ?? "none"] ? "shared" : "window";
}
