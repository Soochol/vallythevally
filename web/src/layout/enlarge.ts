import { acrossOf, overlaps, sharedLength, spanOf, WINDOW_GAP, type Axis, type Size, type Span } from "./canvas/geometry";
import type { WindowKind } from "./kinds";
import type { Rect } from "./placement";

export type EnlargeShare = { w: number; h: number };

const CHART_SHARE: EnlargeShare = { w: 0.72, h: 0.76 };
const OTHER_SHARE: EnlargeShare = { w: 0.46, h: 0.76 };
const NOISE = 1e-6;
const LEAST_LENGTH = 1;
const GROWTH_OF_REST = 0.4;

export const enlargeShare = (kind: WindowKind): EnlargeShare => (kind === "chart" ? CHART_SHARE : OTHER_SHARE);

const inside = (rect: Rect, area: Size): boolean =>
  rect.w > 0 && rect.h > 0 && rect.x >= -NOISE && rect.y >= -NOISE && rect.x + rect.w <= area.w + NOISE && rect.y + rect.h <= area.h + NOISE;

const laidApart = (rects: readonly Rect[], area: Size): boolean =>
  rects.every((rect, index) => inside(rect, area) && rects.slice(index + 1).every((other) => !overlaps(rect, other, NOISE)));

type Follows = { leader: number; gap: number };

function pulledInside(rect: Rect, area: Size): Rect {
  const w = Math.max(LEAST_LENGTH, Math.min(rect.w, area.w));
  const h = Math.max(LEAST_LENGTH, Math.min(rect.h, area.h));
  return { x: Math.max(0, Math.min(rect.x, area.w - w)), y: Math.max(0, Math.min(rect.y, area.h - h)), w, h };
}

function spreadAlong(boxes: readonly Rect[], follows: readonly (readonly Follows[])[], axis: Axis, extent: number): Span[] {
  const centre = (index: number) => spanOf(boxes[index]!, axis).start + spanOf(boxes[index]!, axis).size / 2;
  const order = boxes.map((_, index) => index).sort((a, b) => centre(a) - centre(b) || a - b);
  const spans = boxes.map((box) => spanOf(box, axis));
  for (const index of order) {
    const { start, size } = spans[index]!;
    spans[index] = { start: Math.max(start, ...follows[index]!.map(({ leader, gap }) => spans[leader]!.start + spans[leader]!.size + gap)), size };
  }
  const scale = Math.min(1, extent / Math.max(...spans.map(({ start, size }) => start + size)));
  return spans.map(({ start, size }) => ({ start: start * scale, size: size * scale }));
}

function separate(rects: readonly Rect[], area: Size): Rect[] {
  const boxes = rects.map((rect) => pulledInside(rect, area));
  const follows: Record<Axis, Follows[][]> = { x: boxes.map(() => []), y: boxes.map(() => []) };
  boxes.forEach((a, i) =>
    boxes.forEach((b, j) => {
      if (j <= i) return;
      const shared = { x: sharedLength(a, b, "x"), y: sharedLength(a, b, "y") };
      const axis: Axis = shared.x / area.w <= shared.y / area.h ? "x" : "y";
      const gap = overlaps(a, b, NOISE) ? WINDOW_GAP : Math.max(0, Math.min(WINDOW_GAP, -shared[axis]));
      const first = spanOf(a, axis);
      const second = spanOf(b, axis);
      const [leader, trailer] = first.start + first.size / 2 <= second.start + second.size / 2 ? [i, j] : [j, i];
      follows[axis][trailer]!.push({ leader, gap });
    }),
  );
  const x = spreadAlong(boxes, follows.x, "x", area.w);
  const y = spreadAlong(boxes, follows.y, "y", area.h);
  return boxes.map((_, index) => ({ x: x[index]!.start, y: y[index]!.start, w: x[index]!.size, h: y[index]!.size }));
}

function gapAfter(rect: Rect, rects: readonly Rect[], axis: Axis): number {
  const { start, size } = spanOf(rect, axis);
  const distances = rects
    .filter((other) => other !== rect && sharedLength(rect, other, acrossOf(axis)) > NOISE)
    .map((other) => spanOf(other, axis).start - start - size)
    .filter((distance) => distance >= -NOISE);
  return Math.max(0, Math.min(WINDOW_GAP, ...distances));
}

function warpAlong(rects: readonly Rect[], focus: Rect, axis: Axis, extent: number, share: number): Span[] {
  const total = extent + WINDOW_GAP;
  const from = spanOf(focus, axis).start;
  const to = from + spanOf(focus, axis).size + gapAfter(focus, rects, axis);
  const wanted = Math.max(total * share, to - from + (total - (to - from)) * GROWTH_OF_REST);
  if (to - from >= wanted) return rects.map((rect) => spanOf(rect, axis));
  const rest = total - wanted;
  const trailing = total - to;
  const leading = from + trailing > 0 ? (rest * from) / (from + trailing) : 0;
  const warp = (value: number): number => {
    if (value === Infinity) return Infinity;
    if (value <= from) return from ? (value / from) * leading : value;
    if (value >= to) return leading + wanted + ((value - to) / (trailing || 1)) * (rest - leading);
    return leading + ((value - from) / (to - from)) * wanted;
  };
  const starts = rects.map((rect) => spanOf(rect, axis).start);
  const spans = rects.map((rect) => {
    const { start, size } = spanOf(rect, axis);
    const gap = gapAfter(rect, rects, axis);
    const warped = warp(start);
    const room = warp(start + size + gap) - warped;
    const nextStart = Math.min(...starts.filter((other) => other >= start + size - NOISE));
    return { start: warped, size: Math.min(room - Math.min(gap, room / 2), warp(nextStart) - warped) };
  });
  const scale = Math.min(1, extent / Math.max(...spans.map(({ start, size }) => start + size)));
  return spans.map(({ start, size }) => ({ start: start * scale, size: size * scale }));
}

export function enlargedRects<Key extends string>(
  rects: ReadonlyMap<Key, Rect>,
  focus: Key,
  area: Size,
  share: EnlargeShare,
): ReadonlyMap<Key, Rect> {
  const keys = [...rects.keys()];
  const focused = keys.indexOf(focus);
  if (focused < 0) return rects;
  const given = [...rects.values()];
  const apart = laidApart(given, area) ? given : separate(given, area);
  const x = warpAlong(apart, apart[focused]!, "x", area.w, share.w);
  const y = warpAlong(apart, apart[focused]!, "y", area.h, share.h);
  return new Map(keys.map((key, index) => [key, { x: x[index]!.start, y: y[index]!.start, w: x[index]!.size, h: y[index]!.size }]));
}
