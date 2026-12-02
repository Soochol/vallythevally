import { describe, expect, it } from "vitest";
import {
  clampDragRange,
  clampResizeRange,
  formatRangeTag,
  isEarlyListingIndex,
  shiftIndexRange,
} from "./rangeSelect";

describe("similar rangeSelect", () => {
  it("clamps drag selection to 3~15 bars in both directions", () => {
    expect(clampDragRange(50, 56, 100)).toEqual({ start: 50, end: 56, count: 7, clamped: null });
    expect(clampDragRange(50, 75, 100)).toEqual({ start: 50, end: 64, count: 15, clamped: "max" });
    expect(clampDragRange(50, 20, 100)).toEqual({ start: 36, end: 50, count: 15, clamped: "max" });
    expect(clampDragRange(50, 51, 100)).toEqual({ start: 50, end: 51, count: 2, clamped: "min" });
  });

  it("clamps left and right resize handles within 3~15 bars", () => {
    expect(clampResizeRange("left", 50, 56, 30, 100)).toEqual({ start: 42, end: 56, count: 15, clamped: "max" });
    expect(clampResizeRange("left", 50, 56, 56, 100)).toEqual({ start: 54, end: 56, count: 3, clamped: "min" });
    expect(clampResizeRange("right", 50, 56, 80, 100)).toEqual({ start: 50, end: 64, count: 15, clamped: "max" });
    expect(clampResizeRange("right", 50, 56, 50, 100)).toEqual({ start: 50, end: 52, count: 3, clamped: "min" });
    expect(clampResizeRange("left", 0, 1, 0, 2)).toEqual({ start: 0, end: 1, count: 2, clamped: "min" });
    expect(clampResizeRange("right", 0, 1, 1, 2)).toEqual({ start: 0, end: 1, count: 2, clamped: "min" });
  });

  it("shifts range preserving width within bar bounds", () => {
    expect(shiftIndexRange(50, 56, 5, 100)).toEqual({ start: 55, end: 61, count: 7 });
    expect(shiftIndexRange(50, 56, 100, 100)).toEqual({ start: 93, end: 99, count: 7 });
    expect(shiftIndexRange(50, 56, -100, 100)).toEqual({ start: 0, end: 6, count: 7 });
  });

  it("formats range tag and detects early listing bars", () => {
    expect(formatRangeTag("2026-11-24", "2026-12-02", 7, null)).toBe("7봉 · 11.24–12.02");
    expect(formatRangeTag("2026-11-10", "2026-11-28", 15, "max")).toBe("15봉 · 11.10–11.28 · 3~15봉");
    expect(isEarlyListingIndex(40, false)).toBe(true);
    expect(isEarlyListingIndex(40, false, "nxt")).toBe(false);
    expect(isEarlyListingIndex(40, true)).toBe(false);
    expect(isEarlyListingIndex(80, false)).toBe(false);
  });
});
