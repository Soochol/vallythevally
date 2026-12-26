import { describe, expect, it } from "vitest";
import { clampSheetDragWidth, RAIL_RESERVE_PX, resolveSheetWidthPx, SHEET_NARROW_WIDTH } from "./sheetLayout";

describe("sheetLayout", () => {
  it("resolves narrow, half, and wide widths monotonically", () => {
    const available = 1440 - RAIL_RESERVE_PX;
    expect(resolveSheetWidthPx("narrow", available)).toBe(SHEET_NARROW_WIDTH);
    expect(resolveSheetWidthPx("half", available)).toBe(Math.round(available * 0.5));
    expect(resolveSheetWidthPx("wide", available)).toBe(Math.round((available * 2) / 3));

    const compactAvailable = 700;
    const narrow = resolveSheetWidthPx("narrow", compactAvailable);
    const half = resolveSheetWidthPx("half", compactAvailable);
    const wide = resolveSheetWidthPx("wide", compactAvailable);
    expect(narrow).toBe(360);
    expect(half).toBeGreaterThanOrEqual(narrow);
    expect(wide).toBeGreaterThanOrEqual(half);

    expect(resolveSheetWidthPx("narrow", 300)).toBe(284);
    expect(resolveSheetWidthPx("narrow", 200)).toBe(280);
  });

  it("clamps drag preview width", () => {
    const available = 1370;
    expect(clampSheetDragWidth(100, available)).toBe(280);
    expect(clampSheetDragWidth(600.4, available)).toBe(600);
    expect(clampSheetDragWidth(2000, available)).toBe(Math.round(available * 0.78));
    expect(clampSheetDragWidth(Number.NaN, available)).toBe(360);

  });
});
