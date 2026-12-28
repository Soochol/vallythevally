import type { WindowId } from "../kinds";
import type { Rect } from "../placement";
import { acrossOf, clamp, sharedLength, spanOf, widestTouchingGap, withSpan, type Area, type Axis, type Size } from "./geometry";
import { HANDLE_SIDES, resizeRect, type Guides, type Offset, type ResizeHandle, type Side } from "./snap";

const ADJACENT_TOLERANCE = 2;
const MIN_SHARED_LENGTH = 0.5;

export type EdgeSides = { before: WindowId[]; after: WindowId[] };
export type SharedEdges = { x: EdgeSides | null; y: EdgeSides | null };

export type SharedResizeInput = {
  rects: ReadonlyMap<WindowId, Rect>;
  grabbed: WindowId;
  handle: ResizeHandle;
  offset: Offset;
  minSizeOf: (window: WindowId) => Size;
  area: Area;
};
export type SharedResize = { rects: ReadonlyMap<WindowId, Rect>; guides: Guides; atMinimum: boolean };

const AXIS_HANDLES: Record<Axis, Record<Side, ResizeHandle>> = { x: { start: "w", end: "e" }, y: { start: "n", end: "s" } };

const edgeOf = (rect: Rect, axis: Axis, side: Side): number => {
  const { start, size } = spanOf(rect, axis);
  return side === "start" ? start : start + size;
};

const reachAlong = (rects: ReadonlyMap<WindowId, Rect>, axis: Axis): number => widestTouchingGap([...rects.values()], axis) + ADJACENT_TOLERANCE;

const touches = (gap: number, reach: number): boolean => gap >= -ADJACENT_TOLERANCE && gap <= reach;

function sitsDiagonally(rects: ReadonlyMap<WindowId, Rect>, grabbed: Rect, handle: ResizeHandle): boolean {
  const sides = HANDLE_SIDES[handle];
  const gapFrom = (other: Rect, axis: Axis, side: Side) =>
    side === "end" ? edgeOf(other, axis, "start") - edgeOf(grabbed, axis, "end") : edgeOf(grabbed, axis, "start") - edgeOf(other, axis, "end");
  const { x, y } = sides;
  return x !== null && y !== null && [...rects.values()].some((other) => touches(gapFrom(other, "x", x), reachAlong(rects, "x")) && touches(gapFrom(other, "y", y), reachAlong(rects, "y")));
}

function linkedSides(rects: ReadonlyMap<WindowId, Rect>, grabbed: WindowId, axis: Axis, side: Side, leastShared: number): EdgeSides {
  const before = new Map<WindowId, Rect>();
  const after = new Map<WindowId, Rect>();
  const origin = rects.get(grabbed);
  if (origin) (side === "end" ? before : after).set(grabbed, origin);
  const reach = reachAlong(rects, axis);
  const faces = (leading: Rect, trailing: Rect) =>
    touches(edgeOf(trailing, axis, "start") - edgeOf(leading, axis, "end"), reach) && sharedLength(leading, trailing, acrossOf(axis)) > leastShared;
  let grew = true;
  while (grew) {
    grew = false;
    for (const [id, rect] of rects) {
      if (before.has(id) || after.has(id)) continue;
      if ([...before.values()].some((leading) => faces(leading, rect))) after.set(id, rect);
      else if ([...after.values()].some((trailing) => faces(rect, trailing))) before.set(id, rect);
      else continue;
      grew = true;
    }
  }
  return { before: [...before.keys()], after: [...after.keys()] };
}

function sidesAlong(rects: ReadonlyMap<WindowId, Rect>, grabbed: WindowId, handle: ResizeHandle, axis: Axis): { side: Side; sides: EdgeSides } | null {
  const side = HANDLE_SIDES[handle][axis];
  const origin = rects.get(grabbed);
  if (!side || !origin) return null;
  const leastShared = sitsDiagonally(rects, origin, handle) ? -reachAlong(rects, acrossOf(axis)) : MIN_SHARED_LENGTH;
  return { side, sides: linkedSides(rects, grabbed, axis, side, leastShared) };
}

export function sharedEdge(rects: ReadonlyMap<WindowId, Rect>, grabbed: WindowId, handle: ResizeHandle): SharedEdges {
  const along = (axis: Axis): EdgeSides | null => {
    const found = sidesAlong(rects, grabbed, handle, axis);
    return found && found.sides.before.length > 0 && found.sides.after.length > 0 ? found.sides : null;
  };
  return { x: along("x"), y: along("y") };
}

export type SharedLine = { axis: Axis; center: number; start: number; length: number };

export function sharedLines(rects: ReadonlyMap<WindowId, Rect>, edges: SharedEdges): SharedLine[] {
  return (["x", "y"] as const).flatMap((axis) => {
    const sides = edges[axis];
    if (!sides) return [];
    const spansOf = (ids: readonly WindowId[], along: Axis) => ids.map((id) => spanOf(rects.get(id)!, along));
    const leading = Math.max(...spansOf(sides.before, axis).map(({ start, size }) => start + size));
    const trailing = Math.min(...spansOf(sides.after, axis).map(({ start }) => start));
    const across = spansOf([...sides.before, ...sides.after], acrossOf(axis));
    const start = Math.min(...across.map((span) => span.start));
    return [{ axis, center: (leading + trailing) / 2, start, length: Math.max(...across.map((span) => span.start + span.size)) - start }];
  });
}

export function resizeShared({ rects, grabbed, handle, offset, minSizeOf, area }: SharedResizeInput): SharedResize {
  const next = new Map(rects);
  const changed = new Set<WindowId>();
  const guides: Guides = { x: null, y: null };
  let atMinimum = false;
  for (const axis of ["x", "y"] as const) {
    const found = sidesAlong(rects, grabbed, handle, axis);
    const origin = rects.get(grabbed);
    if (!found || !origin) continue;
    const { side, sides: { before, after } } = found;
    const linked = new Set([...before, ...after]);
    const others = [...rects].filter(([id]) => !linked.has(id)).map(([, rect]) => rect);
    const min = minSizeOf(grabbed);
    const held = { w: Math.min(origin.w, min.w), h: Math.min(origin.h, min.h) };
    const alone = resizeRect(origin, AXIS_HANDLES[axis][side], offset, held, others, area);
    const wanted = edgeOf(alone.rect, axis, side) - edgeOf(origin, axis, side);
    const spare = (id: WindowId) => {
      const least = minSizeOf(id);
      return Math.max(0, spanOf(rects.get(id)!, axis).size - (axis === "x" ? least.w : least.h));
    };
    const moved = clamp(wanted, Math.max(-Infinity, ...before.map((id) => -spare(id))), Math.min(Infinity, ...after.map(spare)));
    if (moved !== wanted || alone.atMinimum) atMinimum = true;
    if (moved === wanted) guides[axis] = alone.guides[axis];
    if (moved === 0) continue;
    for (const id of linked) {
      const rect = next.get(id)!;
      const { start, size } = spanOf(rect, axis);
      next.set(id, withSpan(rect, axis, before.includes(id) ? { start, size: size + moved } : { start: start + moved, size: size - moved }));
      changed.add(id);
    }
  }
  return { rects: new Map([...changed].map((id) => [id, next.get(id)!])), guides, atMinimum };
}
