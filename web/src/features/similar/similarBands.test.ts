import { describe, expect, it } from "vitest";
import type { Bar } from "../../api/generated/Bar";
import {
  afterFlowPixels,
  bandPixels,
  EMPTY_BAND_SCENE,
  hitSelectionAt,
  hitTestSelection,
  resolveBandScene,
  sceneAttributes,
  sceneEquals,
  sceneWithDraft,
} from "./similarBands";

const SPACING = 10;
const logicalToX = (index: number): number | null => index * SPACING + SPACING / 2;

function dailyBars(count: number, firstDate = "2026-10-05"): Bar[] {
  const origin = Date.parse(`${firstDate}T09:00:00+09:00`);
  return Array.from({ length: count }, (_, i) => ({
    t: Math.floor((origin + i * 86_400_000) / 1000),
    o: 1,
    h: 2,
    l: 0,
    c: 1,
    v: 1,
  }));
}

describe("bandPixels", () => {
  it("pads half a bar on both sides and clips to the plot", () => {
    expect(bandPixels({ startIdx: 2, endIdx: 4 }, logicalToX, SPACING, 200)).toEqual({ left: 20.5, right: 49.5 });
    expect(bandPixels({ startIdx: 0, endIdx: 1 }, logicalToX, SPACING, 12)).toEqual({ left: 0.5, right: 12 });
  });

  it("is null for an empty plot, an unprojectable index, or a band wholly outside the plot", () => {
    expect(bandPixels({ startIdx: 2, endIdx: 4 }, logicalToX, SPACING, 0)).toBeNull();
    expect(bandPixels({ startIdx: 2, endIdx: 4 }, () => null, SPACING, 200)).toBeNull();
    expect(bandPixels({ startIdx: 30, endIdx: 32 }, logicalToX, SPACING, 100)).toBeNull();
  });
});

describe("afterFlowPixels", () => {
  it("starts at the case end edge and reports it as the boundary line", () => {
    const after = afterFlowPixels({ startIdx: 2, endIdx: 4 }, 9, logicalToX, SPACING, 400);
    expect(after).toEqual({ left: 49.5, right: 99.5, boundaryX: 49.5 });
  });

  it("has no boundary line when the case ended left of the plot but still shades the visible after-flow", () => {
    const shifted = (index: number) => (index - 20) * SPACING + SPACING / 2;
    const after = afterFlowPixels({ startIdx: 14, endIdx: 18 }, 22, shifted, SPACING, 400);
    expect(after?.boundaryX).toBeNull();
    expect(after?.left).toBe(0);
  });

  it("is null when there is no bar after the case or the shade would be thinner than 8px", () => {
    expect(afterFlowPixels({ startIdx: 2, endIdx: 4 }, 4, logicalToX, SPACING, 400)).toBeNull();
    expect(afterFlowPixels({ startIdx: 2, endIdx: 4 }, 5, logicalToX, SPACING, 52)).toBeNull();
  });
});

describe("hit testing", () => {
  const pixels = { left: 100, right: 160 };

  it("prefers the nearer resize handle over the body", () => {
    expect(hitTestSelection(pixels, 98)).toBe("resize-left");
    expect(hitTestSelection(pixels, 104)).toBe("resize-left");
    expect(hitTestSelection(pixels, 158)).toBe("resize-right");
    expect(hitTestSelection(pixels, 130)).toBe("move");
    expect(hitTestSelection(pixels, 90)).toBeNull();
    expect(hitTestSelection(pixels, 170)).toBeNull();
  });

  it("splits a narrow band between the two handles by distance", () => {
    const narrow = { left: 100, right: 108 };
    expect(hitTestSelection(narrow, 102)).toBe("resize-left");
    expect(hitTestSelection(narrow, 106)).toBe("resize-right");
  });

  it("shares the band geometry with drawing and checks the vertical extent", () => {
    const plot = { left: 0, top: 0, width: 400, height: 200 };
    const range = { startIdx: 10, endIdx: 14 };
    const drawn = bandPixels(range, logicalToX, SPACING, plot.width)!;
    expect(hitSelectionAt(plot, range, logicalToX, SPACING, drawn.left, 100)).toBe("resize-left");
    expect(hitSelectionAt(plot, range, logicalToX, SPACING, drawn.right, 100)).toBe("resize-right");
    expect(hitSelectionAt(plot, range, logicalToX, SPACING, (drawn.left + drawn.right) / 2, 100)).toBe("move");
    expect(hitSelectionAt(plot, range, logicalToX, SPACING, (drawn.left + drawn.right) / 2, 1)).toBeNull();
    expect(hitSelectionAt(plot, range, logicalToX, SPACING, (drawn.left + drawn.right) / 2, 199)).toBeNull();
  });
});

describe("resolveBandScene", () => {
  const bars = dailyBars(30);

  it("places the case, the after-flow end and the reference selection by date", () => {
    const scene = resolveBandScene({
      bars,
      hasOlderBars: false,
      caseDates: { start: "2026-10-12", end: "2026-10-16" },
      refDates: { start: "2026-10-26", end: "2026-10-30" },
      suggestsRecent: false,
      afterFlowDays: 10,
      period: "D",
    });
    expect(scene.caseRange).toEqual({ startIdx: 7, endIdx: 11 });
    expect(scene.afterEndIdx).toBe(21);
    expect(scene.selection).toEqual({ range: { startIdx: 21, endIdx: 25 }, clamped: null, draft: false, suggested: false });
  });

  it("suggests the last five daily bars only when asked and no reference is on the chart", () => {
    const suggestion = { bars, hasOlderBars: false, caseDates: null, refDates: null, suggestsRecent: true, afterFlowDays: 10 } as const;
    expect(resolveBandScene({ ...suggestion, period: "D" }).selection).toEqual({ range: { startIdx: 25, endIdx: 29 }, clamped: null, draft: false, suggested: true });
    expect(resolveBandScene({ ...suggestion, period: "W" })).toEqual(EMPTY_BAND_SCENE);
    expect(resolveBandScene({ ...suggestion, suggestsRecent: false, period: "D" })).toEqual(EMPTY_BAND_SCENE);
    expect(resolveBandScene({ ...suggestion, bars: bars.slice(0, 4), period: "D" })).toEqual(EMPTY_BAND_SCENE);
  });

  it("caps the after-flow at the last loaded bar and drops it when the case ends on the last bar", () => {
    const capped = resolveBandScene({
      bars,
      hasOlderBars: false,
      caseDates: { start: "2026-10-28", end: "2026-11-01" },
      refDates: null,
      suggestsRecent: false,
      afterFlowDays: 10,
      period: "D",
    });
    expect(capped.caseRange).toEqual({ startIdx: 23, endIdx: 27 });
    expect(capped.afterEndIdx).toBe(29);
    const lastOnly = resolveBandScene({
      bars,
      hasOlderBars: false,
      caseDates: { start: "2026-11-01", end: "2026-11-03" },
      refDates: null,
      suggestsRecent: false,
      afterFlowDays: 10,
      period: "D",
    });
    expect(lastOnly.caseRange).toEqual({ startIdx: 27, endIdx: 29 });
    expect(lastOnly.afterEndIdx).toBeNull();
  });

  it("leaves everything empty when older bars are not loaded for a straddling case", () => {
    const scene = resolveBandScene({
      bars,
      hasOlderBars: true,
      caseDates: { start: "2026-09-28", end: "2026-10-08" },
      refDates: { start: "2026-09-28", end: "2026-10-08" },
      suggestsRecent: false,
      afterFlowDays: 10,
      period: "D",
    });
    expect(scene).toEqual(EMPTY_BAND_SCENE);
  });
});

describe("scene identity and attributes", () => {
  it("compares scenes by value", () => {
    const a = sceneWithDraft({ startIdx: 3, endIdx: 7 }, null);
    expect(sceneEquals(a, sceneWithDraft({ startIdx: 3, endIdx: 7 }, null))).toBe(true);
    expect(sceneEquals(a, sceneWithDraft({ startIdx: 3, endIdx: 8 }, null))).toBe(false);
    expect(sceneEquals(a, sceneWithDraft({ startIdx: 3, endIdx: 7 }, "max"))).toBe(false);
    expect(sceneEquals(a, EMPTY_BAND_SCENE)).toBe(false);
  });

  it("exposes the indices as data attributes and omits the empty ones", () => {
    expect(sceneAttributes(EMPTY_BAND_SCENE)).toEqual({
      "data-scene-case": undefined,
      "data-scene-after-end": undefined,
      "data-scene-selection": undefined,
      "data-scene-suggested": undefined,
      "data-scene-draft": undefined,
      "data-scene-clamped": undefined,
    });
    expect(
      sceneAttributes({
        caseRange: { startIdx: 7, endIdx: 11 },
        afterEndIdx: 21,
        selection: { range: { startIdx: 3, endIdx: 5 }, clamped: "min", draft: true, suggested: false },
      }),
    ).toEqual({
      "data-scene-case": "7-11",
      "data-scene-after-end": "21",
      "data-scene-selection": "3-5",
      "data-scene-suggested": undefined,
      "data-scene-draft": "true",
      "data-scene-clamped": "min",
    });
  });
});
