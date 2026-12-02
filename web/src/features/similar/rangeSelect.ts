import type { KstDate } from "../../api/generated/KstDate";

export const MIN_SELECT_BARS = 3;
export const MAX_SELECT_BARS = 15;
export const DRAG_THRESHOLD_PX = 4;
export const MIN_FRAME_BAR_INDEX = 64;

export type ClampState = "min" | "max" | null;

export interface ClampedIndexRange {
  readonly start: number;
  readonly end: number;
  readonly count: number;
  readonly clamped: ClampState;
}

export function clampDragRange(anchor: number, current: number, barCount: number): ClampedIndexRange {
  if (barCount <= 0) return { start: 0, end: 0, count: 0, clamped: "min" };
  const maxIdx = barCount - 1;
  const a = Math.max(0, Math.min(maxIdx, Math.trunc(anchor)));
  const c = Math.max(0, Math.min(maxIdx, Math.trunc(current)));
  const rawSpan = Math.abs(c - a) + 1;
  if (rawSpan > MAX_SELECT_BARS) {
    const dir = c >= a ? 1 : -1;
    const clampedEnd = Math.max(0, Math.min(maxIdx, a + dir * (MAX_SELECT_BARS - 1)));
    const start = Math.min(a, clampedEnd);
    const end = Math.max(a, clampedEnd);
    return { start, end, count: end - start + 1, clamped: "max" };
  }
  const start = Math.min(a, c);
  const end = Math.max(a, c);
  const count = end - start + 1;
  return { start, end, count, clamped: count < MIN_SELECT_BARS ? "min" : null };
}

export function clampResizeRange(
  edge: "left" | "right",
  start: number,
  end: number,
  target: number,
  barCount: number,
): ClampedIndexRange {
  if (barCount <= 0) return { start: 0, end: 0, count: 0, clamped: "min" };
  const maxIdx = barCount - 1;
  const s = Math.max(0, Math.min(maxIdx, Math.trunc(start)));
  const e = Math.max(s, Math.min(maxIdx, Math.trunc(end)));
  const t = Math.max(0, Math.min(maxIdx, Math.trunc(target)));

  if (edge === "left") {
    const minLeft = Math.max(0, e - (MAX_SELECT_BARS - 1));
    const maxLeft = Math.max(0, e - (MIN_SELECT_BARS - 1));
    if (t < minLeft) {
      return { start: minLeft, end: e, count: e - minLeft + 1, clamped: "max" };
    }
    if (t > maxLeft) {
      return { start: maxLeft, end: e, count: e - maxLeft + 1, clamped: "min" };
    }
    return { start: t, end: e, count: e - t + 1, clamped: null };
  }

  const minRight = Math.min(maxIdx, s + (MIN_SELECT_BARS - 1));
  const maxRight = Math.min(maxIdx, s + (MAX_SELECT_BARS - 1));
  if (t > maxRight) {
    return { start: s, end: maxRight, count: maxRight - s + 1, clamped: "max" };
  }
  if (t < minRight) {
    return { start: s, end: minRight, count: minRight - s + 1, clamped: "min" };
  }
  return { start: s, end: t, count: t - s + 1, clamped: null };
}

export function shiftIndexRange(
  start: number,
  end: number,
  delta: number,
  barCount: number,
): { readonly start: number; readonly end: number; readonly count: number } {
  if (barCount <= 0) return { start: 0, end: 0, count: 0 };
  const maxIdx = barCount - 1;
  const width = Math.max(0, Math.trunc(end) - Math.trunc(start));
  const clampedStart = Math.max(0, Math.min(maxIdx - width, Math.trunc(start) + Math.trunc(delta)));
  const clampedEnd = Math.min(maxIdx, clampedStart + width);
  return { start: clampedStart, end: clampedEnd, count: clampedEnd - clampedStart + 1 };
}

export function formatRangeTag(startDate: KstDate, endDate: KstDate, count: number, clamped: ClampState): string {
  const s = `${startDate.slice(5, 7)}.${startDate.slice(8, 10)}`;
  const e = `${endDate.slice(5, 7)}.${endDate.slice(8, 10)}`;
  const base = `${count}봉 · ${s}–${e}`;
  return clamped !== null ? `${base} · 3~15봉` : base;
}

export function isEarlyListingIndex(endIndex: number, hasOlderBars: boolean): boolean {
  return !hasOlderBars && endIndex < MIN_FRAME_BAR_INDEX;
}
