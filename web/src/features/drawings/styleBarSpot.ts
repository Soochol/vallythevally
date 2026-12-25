import type { RefObject } from "react";
import type { Box } from "../../chart/drawings/geometry";
import type { Placement, Rect } from "../../ui/position";

export interface PaneBounds {
  readonly top: number;
  readonly height: number;
  readonly width: number;
}

const EDGE = 8;
const CLEARANCE = 14;
const LEGEND_BOTTOM = 48;

export const clampTo = (value: number, min: number, max: number): number => Math.max(min, Math.min(value, Math.max(min, max)));

export function styleBarSpot(bounds: Box | null, bar: { readonly width: number; readonly height: number }, pane: PaneBounds): { x: number; y: number } {
  const top = pane.top === 0 ? LEGEND_BOTTOM : pane.top + EDGE;
  const lowest = Math.max(top, pane.top + pane.height - bar.height - EDGE);
  const rightmost = Math.max(EDGE, pane.width - bar.width - EDGE);
  if (bounds === null) return { x: clampTo(20, EDGE, rightmost), y: clampTo(top + CLEARANCE, top, lowest) };
  const x = clampTo((bounds.x1 + bounds.x2 - bar.width) / 2, EDGE, rightmost);
  const above = bounds.y1 - bar.height - CLEARANCE;
  if (above >= top) return { x, y: Math.min(above, lowest) };
  const below = bounds.y2 + CLEARANCE;
  if (below <= lowest) return { x, y: Math.max(below, top) };
  const middle = clampTo((bounds.y1 + bounds.y2 - bar.height) / 2, top, lowest);
  const right = bounds.x2 + CLEARANCE;
  if (right <= rightmost) return { x: Math.max(right, EDGE), y: middle };
  const left = bounds.x1 - bar.width - CLEARANCE;
  if (left >= EDGE) return { x: left, y: middle };
  return { x, y: top };
}

export function besideStyleBar(trigger: RefObject<HTMLElement | null>): { placement: Placement; anchorRect(): Rect | undefined } {
  const barOf = () => trigger.current?.closest(".drawing-floating") ?? null;
  return { placement: barOf() === null ? "bottom" : "right", anchorRect: () => (barOf() ?? trigger.current)?.getBoundingClientRect() };
}
