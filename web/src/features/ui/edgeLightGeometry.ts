export type EdgeReach = "edges" | "deep-edges" | "corners";

export interface EdgeLightPoint {
  readonly x: number;
  readonly y: number;
}

export interface EdgeLightSize {
  readonly width: number;
  readonly height: number;
}

const REACH_PX = 64;
const EDGE_GRIP_PX = 3;
const DEEP_GRIP_PX = 9;
const DEEP_TOP_GRIP_PX = 5;
const CORNER_PX = 14;
const EDGE_STRENGTH = 0.8;

export function edgeLightStrength(point: EdgeLightPoint, size: EdgeLightSize, reach: EdgeReach): number {
  const toSide = Math.min(Math.abs(point.x), Math.abs(size.width - point.x));
  const toEnd = Math.min(Math.abs(point.y), Math.abs(size.height - point.y));
  if (toSide < CORNER_PX && toEnd < CORNER_PX) return 1;
  if (reach === "edges") return Math.min(toSide, toEnd) <= EDGE_GRIP_PX ? EDGE_STRENGTH : 0;
  if (reach === "deep-edges") {
    const besideHead = point.y < CORNER_PX * 2;
    const held = toSide <= (besideHead ? EDGE_GRIP_PX : DEEP_GRIP_PX) || point.y <= DEEP_TOP_GRIP_PX || size.height - point.y <= DEEP_GRIP_PX;
    return held ? EDGE_STRENGTH : 0;
  }
  return Math.max(0, 1 - Math.hypot(toSide, toEnd) / REACH_PX) * EDGE_STRENGTH;
}

export function pinnedEdgePosition(handle: string | null): { readonly x?: string; readonly y?: string } {
  if (handle === null) return {};
  return {
    x: handle.includes("w") ? "0%" : handle.includes("e") ? "100%" : undefined,
    y: handle.includes("n") ? "0%" : handle.includes("s") ? "100%" : undefined,
  };
}

export type NearbyEdgeLight = EdgeLightPoint & { readonly strength: number };

const TRAVEL_MEMORY = 0.82;
const LEAST_LEANING_RADIUS = 180;
const LEANING_SHARE = 0.8;

export const smoothedTravel = (travel: EdgeLightPoint, step: EdgeLightPoint): EdgeLightPoint => ({
  x: travel.x * TRAVEL_MEMORY + step.x * (1 - TRAVEL_MEMORY),
  y: travel.y * TRAVEL_MEMORY + step.y * (1 - TRAVEL_MEMORY),
});

export function leaningEdgePosition(travel: EdgeLightPoint): { readonly x: string; readonly y: string } {
  const longest = Math.max(Math.abs(travel.x), Math.abs(travel.y), 0.01);
  return { x: `${50 + (50 * travel.x) / longest}%`, y: `${50 + (50 * travel.y) / longest}%` };
}

export const leaningEdgeRadius = (size: EdgeLightSize): number => Math.max(LEAST_LEANING_RADIUS, Math.min(size.width, size.height) * LEANING_SHARE);
