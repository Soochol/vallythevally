import { clamp, type Axis } from "../../layout/canvas/geometry";
import { cornerPoint } from "../../layout/canvas/junction";
import { HANDLE_SIDES, type Offset, type ResizeHandle, type Side } from "../../layout/canvas/snap";
import type { WindowId } from "../../layout/kinds";
import type { Rect } from "../../layout/placement";

export type EdgeGrip = { axis: Axis; side: Side; shared: boolean; edge: number; middle: number; at: number; start: number; length: number };
export type CornerBar = { window: WindowId; path: string; middle: Offset };
export type BarLayout = { across: number; along: number; length: number; apart: number };

const LENGTH = 112;
const FROM_EDGE = 1;
const FROM_END = 4;
const BEND = 7;
export const ARM = LENGTH / 2;

const isCorner = (handle: ResizeHandle): boolean => HANDLE_SIDES[handle].x !== null && HANDLE_SIDES[handle].y !== null;
const inwardFrom = (side: Side | null): number => (side === "end" ? -1 : side === "start" ? 1 : 0);

function straightWithin(at: number, start: number, length: number): { from: number; to: number } {
  const size = Math.min(LENGTH, Math.max(0, length - FROM_END * 2));
  const margin = size / 2 + FROM_END;
  const middle = clamp(at, start + margin, Math.max(start + margin, start + length - margin));
  return { from: middle - size / 2, to: middle + size / 2 };
}

export function meetingPoint(members: readonly { rect: Rect; handle: ResizeHandle }[]): Offset {
  const points = members.filter(({ handle }) => isCorner(handle)).map(({ rect, handle }) => cornerPoint(rect, handle));
  const middle = (values: readonly number[]) => (Math.min(...values) + Math.max(...values)) / 2;
  return { x: middle(points.map(({ x }) => x)), y: middle(points.map(({ y }) => y)) };
}

export function cornerBar(rect: Rect, handle: ResizeHandle, meeting: Offset): Omit<CornerBar, "window"> {
  const inward = { x: inwardFrom(HANDLE_SIDES[handle].x), y: inwardFrom(HANDLE_SIDES[handle].y) };
  const corner = cornerPoint(rect, handle);
  const x = inward.x === 0 ? meeting.x : corner.x + inward.x * FROM_EDGE;
  const y = inward.y === 0 ? meeting.y : corner.y + inward.y * FROM_EDGE;
  if (inward.x === 0) {
    const { from, to } = straightWithin(x, rect.x, rect.w);
    return { path: `M${from} ${y}H${to}`, middle: { x: (from + to) / 2, y } };
  }
  if (inward.y === 0) {
    const { from, to } = straightWithin(y, rect.y, rect.h);
    return { path: `M${x} ${from}V${to}`, middle: { x, y: (from + to) / 2 } };
  }
  return { path: `M${x + inward.x * ARM} ${y}H${x + inward.x * BEND}Q${x} ${y} ${x} ${y + inward.y * BEND}V${y + inward.y * ARM}`, middle: { x, y } };
}

export function layBars({ side, shared, edge, middle, at, start, length }: EdgeGrip): BarLayout {
  const outward = side === "end" ? 1 : -1;
  const { from, to } = straightWithin(at, start, length);
  return {
    across: edge - outward * FROM_EDGE,
    along: (from + to) / 2,
    length: to - from,
    apart: shared ? 2 * (middle - edge) + outward * FROM_EDGE * 2 : 0,
  };
}
