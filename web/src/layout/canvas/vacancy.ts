import type { WindowId } from "../kinds";
import type { CanvasPlacement, Rect } from "../placement";
import { acrossOf, overlaps, spanOf, toRatio, widestTouchingGap, WINDOW_GAP, withSpan, type Area, type Axis, type Size, type Span } from "./geometry";
import type { Offset } from "./snap";

const EDGE_TOLERANCE = 0.5;
const FIT_TOLERANCE = 5;

export function emptyRectAt(point: Offset, others: readonly Rect[], area: Area, min: Size): Rect | null {
  if (point.x < 0 || point.y < 0 || point.x > area.w || point.y > area.h) return null;
  const tops = [0, ...others.map((other) => other.y + other.h + WINDOW_GAP).filter((top) => top <= point.y)];
  const bottoms = [area.h, ...others.map((other) => other.y - WINDOW_GAP).filter((bottom) => bottom >= point.y)];
  let widest: Rect | null = null;
  for (const top of tops) {
    for (const bottom of bottoms) {
      const h = bottom - top;
      if (h < min.h - EDGE_TOLERANCE) continue;
      let left = 0;
      let right: number = area.w;
      let covered = false;
      for (const other of others) {
        if (other.y + other.h + WINDOW_GAP <= top + EDGE_TOLERANCE || other.y - WINDOW_GAP >= bottom - EDGE_TOLERANCE) continue;
        if (other.x + other.w + WINDOW_GAP <= point.x) left = Math.max(left, other.x + other.w + WINDOW_GAP);
        else if (other.x - WINDOW_GAP >= point.x) right = Math.min(right, other.x - WINDOW_GAP);
        else covered = true;
      }
      const w = right - left;
      if (!covered && w >= min.w - EDGE_TOLERANCE && (!widest || w * h > widest.w * widest.h)) widest = { x: left, y: top, w, h };
    }
  }
  return widest;
}

type NeighbourSide = { axis: Axis; lies: "before" | "after" };

const FILL_ORDER: readonly NeighbourSide[] = [
  { axis: "x", lies: "after" },
  { axis: "x", lies: "before" },
  { axis: "y", lies: "before" },
  { axis: "y", lies: "after" },
];

const endOf = ({ start, size }: Span): number => start + size;

const neighbourly = (gap: number, widest: number): boolean => gap > WINDOW_GAP - FIT_TOLERANCE && gap < widest + FIT_TOLERANCE;

function tiles(spans: readonly Span[], cover: Span, widest: number): boolean {
  const [first] = spans;
  if (!first || Math.abs(first.start - cover.start) > FIT_TOLERANCE) return false;
  let reach = endOf(first);
  for (const span of spans.slice(1)) {
    if (!neighbourly(span.start - reach, widest)) return false;
    reach = endOf(span);
  }
  return Math.abs(reach - endOf(cover)) <= FIT_TOLERANCE;
}

export function fillVacancy(vacated: Rect, rects: ReadonlyMap<WindowId, Rect>): ReadonlyMap<WindowId, Rect> | null {
  if ([...rects.values()].some((rect) => overlaps(rect, vacated))) return null;
  const everything = [vacated, ...rects.values()];
  const widest = { x: widestTouchingGap(everything, "x"), y: widestTouchingGap(everything, "y") };
  for (const { axis, lies } of FILL_ORDER) {
    const across = acrossOf(axis);
    const hole = spanOf(vacated, axis);
    const cover = spanOf(vacated, across);
    const flush = [...rects]
      .filter(([, rect]) => {
        const along = spanOf(rect, axis);
        const gap = lies === "after" ? along.start - endOf(hole) : hole.start - endOf(along);
        const side = spanOf(rect, across);
        return neighbourly(gap, widest[axis]) && side.start >= cover.start - FIT_TOLERANCE && endOf(side) <= endOf(cover) + FIT_TOLERANCE;
      })
      .sort(([, a], [, b]) => spanOf(a, across).start - spanOf(b, across).start);
    if (!tiles(flush.map(([, rect]) => spanOf(rect, across)), cover, widest[across])) continue;
    return new Map(
      flush.map(([id, rect]) => {
        const along = spanOf(rect, axis);
        const grown = lies === "after" ? { start: hole.start, size: endOf(along) - hole.start } : { start: along.start, size: endOf(hole) - along.start };
        return [id, withSpan(rect, axis, grown)];
      }),
    );
  }
  return null;
}

export function canvasWithVacancyFilled(canvas: CanvasPlacement, vacated: Rect, others: ReadonlyMap<WindowId, Rect>, area: Area): CanvasPlacement {
  const grown = fillVacancy(vacated, others);
  if (!grown) return canvas;
  return { ...canvas, rects: { ...canvas.rects, ...Object.fromEntries([...grown].map(([id, rect]) => [id, toRatio(rect, area)])) } };
}
