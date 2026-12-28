import { DEFAULT_DENSITY, type Density } from "../../persist/density";
import { contentMinSize, isLadderKind, isListWindowKind, mergedHeadSaving, WINDOW_HEAD_HEIGHT, type WindowKind } from "../kinds";
import type { Rect } from "../placement";

export type Size = { w: number; h: number };
export type Area = Size & { readonly __brand: "Area" };

export const workArea = (w: number, h: number): Area | null => (w >= 1 && h >= 1 && Number.isFinite(w) && Number.isFinite(h) ? ({ w, h } as Area) : null);

export const SNAP_DISTANCE = 8;
export const WINDOW_GAP = 8;
export const HEAD_GRIP = 80;

export const toPx = (rect: Rect, area: Area): Rect => ({ x: rect.x * area.w, y: rect.y * area.h, w: rect.w * area.w, h: rect.h * area.h });

export const toRatio = (rect: Rect, area: Area): Rect => ({ x: rect.x / area.w, y: rect.y / area.h, w: rect.w / area.w, h: rect.h / area.h });

export function minWindowSize(kind: WindowKind, density: Density = DEFAULT_DENSITY, minWidth?: number): Size {
  const { w, h } = contentMinSize(kind, density, minWidth);
  return { w, h: h + WINDOW_HEAD_HEIGHT - mergedHeadSaving(kind) };
}

export function effectiveMinWindowSize(kind: WindowKind, area: Area, density: Density = DEFAULT_DENSITY, minWidth?: number): Size {
  const base = minWindowSize(kind, density);
  const min = minWindowSize(kind, density, minWidth);
  const w = min.w > base.w ? Math.min(min.w, Math.max(base.w, area.w)) : min.w;
  const h = isLadderKind(kind) ? Math.min(min.h, area.h) : min.h;
  return w === min.w && h === min.h ? min : { w, h };
}

export const clamp = (value: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, value));

const STORED_GAP_RATIO = 0.02;

export const widestTouchingGap = (rects: readonly Rect[], axis: Axis): number =>
  Math.max(WINDOW_GAP, STORED_GAP_RATIO * Math.max(0, ...rects.map((rect) => spanOf(rect, axis).start + spanOf(rect, axis).size)));

const headGrip = (rect: Rect, area: Area): number => Math.min(HEAD_GRIP, rect.w, area.w);

export type Range = { lo: number; hi: number };

export function headRanges(rect: Rect, area: Area): { x: Range; y: Range } {
  const grip = headGrip(rect, area);
  return { x: { lo: grip - rect.w, hi: area.w - grip }, y: { lo: 0, hi: Math.max(0, area.h - WINDOW_HEAD_HEIGHT) } };
}

export function keepHeadInArea(rect: Rect, area: Area): Rect {
  const ranges = headRanges(rect, area);
  const x = clamp(rect.x, ranges.x.lo, ranges.x.hi);
  const y = clamp(rect.y, ranges.y.lo, ranges.y.hi);
  return x === rect.x && y === rect.y ? rect : { ...rect, x, y };
}

export function drawRatioRect(stored: Rect, min: Size, area: Area): Rect {
  const px = toPx(stored, area);
  const w = Math.max(px.w, min.w);
  const h = Math.max(px.h, min.h);
  const grown = w === px.w && h === px.h
    ? px
    : { x: clamp(px.x, Math.min(px.x, 0), area.w - w), y: clamp(px.y, Math.min(px.y, 0), area.h - h), w, h };
  return keepHeadInArea(grown, area);
}

export const headInsetBeyondArea = (rect: Rect, area: Area): number => Math.max(0, rect.x + rect.w - area.w);

export function listInsetBelowArea(kind: WindowKind, rect: Rect, area: Area): number {
  if (!isListWindowKind(kind)) return 0;
  return Math.max(0, Math.min(rect.y + rect.h - area.h, rect.h - minWindowSize(kind).h));
}

const OVERLAP_TOLERANCE = 0.5;

export type Axis = "x" | "y";
export type Span = { start: number; size: number };

export const acrossOf = (axis: Axis): Axis => (axis === "x" ? "y" : "x");

export const spanOf = (rect: Rect, axis: Axis): Span => (axis === "x" ? { start: rect.x, size: rect.w } : { start: rect.y, size: rect.h });

export const withSpan = (rect: Rect, axis: Axis, { start, size }: Span): Rect =>
  axis === "x" ? { ...rect, x: start, w: size } : { ...rect, y: start, h: size };

export function sharedLength(a: Rect, b: Rect, axis: Axis): number {
  const first = spanOf(a, axis);
  const second = spanOf(b, axis);
  return Math.min(first.start + first.size, second.start + second.size) - Math.max(first.start, second.start);
}

export const overlaps = (a: Rect, b: Rect, tolerance: number = OVERLAP_TOLERANCE): boolean =>
  sharedLength(a, b, "x") > tolerance && sharedLength(a, b, "y") > tolerance;

export function boundingRect(rects: readonly [Rect, ...Rect[]]): Rect {
  const x = Math.min(...rects.map((rect) => rect.x));
  const y = Math.min(...rects.map((rect) => rect.y));
  return { x, y, w: Math.max(...rects.map((rect) => rect.x + rect.w)) - x, h: Math.max(...rects.map((rect) => rect.y + rect.h)) - y };
}

export function countOverlaps(rects: readonly Rect[]): number {
  let count = 0;
  rects.forEach((a, i) => rects.slice(i + 1).forEach((b) => (count += overlaps(a, b) ? 1 : 0)));
  return count;
}
