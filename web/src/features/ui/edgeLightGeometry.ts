export type EdgeReach = "edges" | "corners";

export interface EdgeLightPoint {
  readonly x: number;
  readonly y: number;
}

export interface EdgeLightSize {
  readonly width: number;
  readonly height: number;
}

const REACH_PX = 64;
const CORNER_PX = 14;
const EDGE_STRENGTH = 0.8;

export function edgeLightStrength(point: EdgeLightPoint, size: EdgeLightSize, reach: EdgeReach): number {
  const toSide = Math.min(Math.abs(point.x), Math.abs(size.width - point.x));
  const toEnd = Math.min(Math.abs(point.y), Math.abs(size.height - point.y));
  if (toSide < CORNER_PX && toEnd < CORNER_PX) return 1;
  const distance = reach === "edges" ? Math.min(toSide, toEnd) : Math.hypot(toSide, toEnd);
  return Math.max(0, 1 - distance / REACH_PX) * EDGE_STRENGTH;
}

export function pinnedEdgePosition(handle: string | null): { readonly x?: string; readonly y?: string } {
  if (handle === null) return {};
  return {
    x: handle.includes("w") ? "0%" : handle.includes("e") ? "100%" : undefined,
    y: handle.includes("n") ? "0%" : handle.includes("s") ? "100%" : undefined,
  };
}
