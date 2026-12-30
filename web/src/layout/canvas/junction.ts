import type { WindowId } from "../kinds";
import type { Rect } from "../placement";
import { SNAP_DISTANCE } from "./geometry";
import { sharedEdge, type SharedEdges } from "./sharedEdge";
import { HANDLE_SIDES, type Offset, type ResizeHandle } from "./snap";

const CORNER_HANDLES = ["nw", "ne", "sw", "se"] as const satisfies readonly ResizeHandle[];
const FEWEST_WINDOWS = 3;
const TOUCH_TOLERANCE = 2;
const MIN_GRAB_SIZE = 24;
const GRAB_BEYOND_GAP = 8;

export type JunctionCorner = { window: WindowId; handle: ResizeHandle; point: Offset; edges: SharedEdges };
export type JunctionMember = { window: WindowId; handle: ResizeHandle; rect: Rect };
export type JunctionGrab = { corner: JunctionCorner; near: JunctionMember };
export type CanvasJunction = { key: string; center: Offset; size: { w: number; h: number }; corners: readonly [JunctionCorner, ...JunctionCorner[]]; members: readonly JunctionMember[] };

export const cornerPoint = (rect: Rect, handle: ResizeHandle): Offset => ({
  x: HANDLE_SIDES[handle].x === "end" ? rect.x + rect.w : rect.x,
  y: HANDLE_SIDES[handle].y === "end" ? rect.y + rect.h : rect.y,
});

type Meeting = { corner: JunctionCorner; center: Offset; gap: Offset; members: JunctionMember[] };

const HANDLE_AT = { before: { before: "se", after: "ne", none: "e" }, after: { before: "sw", after: "nw", none: "w" }, none: { before: "s", after: "n", none: null } } as const;

const sideOfCenter = (start: number, length: number, center: number) => (start + length <= center + TOUCH_TOLERANCE ? "before" : start >= center - TOUCH_TOLERANCE ? "after" : "none");

function meetingAt(rects: ReadonlyMap<WindowId, Rect>, window: WindowId, handle: ResizeHandle): Meeting | null {
  const edges = sharedEdge(rects, window, handle);
  if (!edges.x || !edges.y) return null;
  const point = cornerPoint(rects.get(window)!, handle);
  const sides = HANDLE_SIDES[handle];
  const facing = {
    x: sides.x === "end" ? Math.min(...edges.x.after.map((id) => rects.get(id)!.x)) : Math.max(...edges.x.before.map((id) => rects.get(id)!.x + rects.get(id)!.w)),
    y: sides.y === "end" ? Math.min(...edges.y.after.map((id) => rects.get(id)!.y)) : Math.max(...edges.y.before.map((id) => rects.get(id)!.y + rects.get(id)!.h)),
  };
  const center = { x: (point.x + facing.x) / 2, y: (point.y + facing.y) / 2 };
  const gap = { x: Math.abs(facing.x - point.x), y: Math.abs(facing.y - point.y) };
  const reaches = (rect: Rect, beyond: Offset) =>
    center.x > rect.x - beyond.x && center.x < rect.x + rect.w + beyond.x && center.y > rect.y - beyond.y && center.y < rect.y + rect.h + beyond.y;
  const members = [...rects].flatMap(([id, rect]): JunctionMember[] => {
    if (!reaches(rect, { x: gap.x / 2 + TOUCH_TOLERANCE, y: gap.y / 2 + TOUCH_TOLERANCE })) return [];
    const side = HANDLE_AT[sideOfCenter(rect.x, rect.w, center.x)][sideOfCenter(rect.y, rect.h, center.y)];
    return side ? [{ window: id, handle: side, rect }] : [];
  });
  const covered = [...rects.values()].some((rect) => reaches(rect, { x: -TOUCH_TOLERANCE, y: -TOUCH_TOLERANCE }));
  return members.length >= FEWEST_WINDOWS && !covered ? { corner: { window, handle, point, edges }, center, gap, members } : null;
}

export function findCanvasJunctions(rects: ReadonlyMap<WindowId, Rect>): CanvasJunction[] {
  const groups: [Meeting, ...Meeting[]][] = [];
  for (const window of rects.keys()) {
    for (const handle of CORNER_HANDLES) {
      const meeting = meetingAt(rects, window, handle);
      if (!meeting) continue;
      const same = groups.find(([first]) => Math.hypot(first.center.x - meeting.center.x, first.center.y - meeting.center.y) <= SNAP_DISTANCE);
      if (same) same.push(meeting);
      else groups.push([meeting]);
    }
  }
  return groups.map(([first, ...rest]) => ({
    key: [first, ...rest].map(({ corner }) => `${corner.window}:${corner.handle}`).join("|"),
    center: first.center,
    size: { w: Math.max(MIN_GRAB_SIZE, first.gap.x + GRAB_BEYOND_GAP * 2), h: Math.max(MIN_GRAB_SIZE, first.gap.y + GRAB_BEYOND_GAP * 2) },
    corners: [first.corner, ...rest.map(({ corner }) => corner)],
    members: first.members,
  }));
}

export const distanceTo = (rect: Rect, at: Offset): number =>
  Math.hypot(Math.max(rect.x - at.x, 0, at.x - rect.x - rect.w), Math.max(rect.y - at.y, 0, at.y - rect.y - rect.h));

export function grabJunction({ corners, members }: CanvasJunction, at: Offset): JunctionGrab {
  const near = members.reduce((best, member) => (distanceTo(member.rect, at) < distanceTo(best.rect, at) ? member : best));
  return { corner: corners.find(({ window }) => window === near.window) ?? corners[0], near };
}

export function linkedHandles({ x, y }: SharedEdges): ReadonlyMap<WindowId, ResizeHandle> {
  const sideOf = (id: WindowId, sides: SharedEdges["x"]) => (sides?.before.includes(id) ? "before" : sides?.after.includes(id) ? "after" : "none");
  const linked = new Set([x, y].flatMap((sides) => (sides ? [...sides.before, ...sides.after] : [])));
  return new Map([...linked].flatMap((id) => {
    const side = HANDLE_AT[sideOf(id, x)][sideOf(id, y)];
    return side ? [[id, side] as const] : [];
  }));
}
