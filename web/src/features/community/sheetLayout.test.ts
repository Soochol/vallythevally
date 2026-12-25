import { describe, expect, it } from "vitest";
import {
  clampSheetDragWidth,
  DEFAULT_SHEET_WIDTHS,
  isSheetWidthPreset,
  isSideSheetTab,
  nearestSheetPreset,
  RAIL_RESERVE_PX,
  resolveSheetWidthPx,
  SHEET_NARROW_WIDTH,
  SHEET_PRESETS,
  SHEET_PUSH_MIN_VIEWPORT,
  SHEET_PUSH_QUERY,
  sheetPaneLayoutFor,
  stepSheetPreset,
} from "./sheetLayout";

describe("sheetLayout", () => {
  it("exposes expected presets, query, and per-tab defaults", () => {
    expect(SHEET_PRESETS).toEqual(["narrow", "half", "wide"]);
    expect(SHEET_PUSH_MIN_VIEWPORT).toBe(1280);
    expect(SHEET_PUSH_QUERY).toBe("(width >= 1280px)");
    expect(RAIL_RESERVE_PX).toBe(56);
    expect(DEFAULT_SHEET_WIDTHS).toEqual({
      alerts: "narrow",
      news: "narrow",
      board: "half",
      requests: "half",
    });
  });

  it("validates side sheet tabs and width presets", () => {
    expect(isSideSheetTab("symbol")).toBe(false);
    expect(isSideSheetTab("news")).toBe(true);
    expect(isSideSheetTab("board")).toBe(true);
    expect(isSideSheetTab("requests")).toBe(true);
    expect(isSideSheetTab("chat")).toBe(false);
    expect(isSideSheetTab(null)).toBe(false);

    expect(isSheetWidthPreset("narrow")).toBe(true);
    expect(isSheetWidthPreset("half")).toBe(true);
    expect(isSheetWidthPreset("wide")).toBe(true);
    expect(isSheetWidthPreset("full")).toBe(false);
    expect(isSheetWidthPreset(360)).toBe(false);
  });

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

  it("clamps drag preview width and snaps to nearest preset", () => {
    const available = 1370;
    expect(clampSheetDragWidth(100, available)).toBe(280);
    expect(clampSheetDragWidth(600.4, available)).toBe(600);
    expect(clampSheetDragWidth(2000, available)).toBe(Math.round(available * 0.78));
    expect(clampSheetDragWidth(Number.NaN, available)).toBe(360);

    expect(nearestSheetPreset(340, available)).toBe("narrow");
    expect(nearestSheetPreset(510, available)).toBe("narrow");
    expect(nearestSheetPreset(540, available)).toBe("half");
    expect(nearestSheetPreset(780, available)).toBe("half");
    expect(nearestSheetPreset(820, available)).toBe("wide");
    expect(nearestSheetPreset(1100, available)).toBe("wide");
  });

  it("steps presets wider and narrower with clamping at bounds", () => {
    expect(stepSheetPreset("narrow", "wider")).toBe("half");
    expect(stepSheetPreset("half", "wider")).toBe("wide");
    expect(stepSheetPreset("wide", "wider")).toBe("wide");
    expect(stepSheetPreset("wide", "narrower")).toBe("half");
    expect(stepSheetPreset("half", "narrower")).toBe("narrow");
    expect(stepSheetPreset("narrow", "narrower")).toBe("narrow");
  });

  it("maps narrow preset or squeezed width to single pane and half/wide to split pane", () => {
    expect(sheetPaneLayoutFor("narrow")).toBe("single");
    expect(sheetPaneLayoutFor("half")).toBe("split");
    expect(sheetPaneLayoutFor("wide")).toBe("split");
    expect(sheetPaneLayoutFor("half", 360)).toBe("single");
    expect(sheetPaneLayoutFor("half", 515)).toBe("split");
    expect(sheetPaneLayoutFor("wide", 685)).toBe("split");
  });
});
