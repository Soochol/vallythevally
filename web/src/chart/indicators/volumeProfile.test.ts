import type { IChartApi, ISeriesApi, SeriesType, Time } from "lightweight-charts";
import { describe, expect, it, vi } from "vitest";
import type { Bar } from "../../api/generated/Bar";
import type { Period } from "../../api/generated/Period";
import type { ThemeTokens } from "../theme";
import { toChartTime } from "../../lib/time";
import type { VolumeProfileSpec } from "./kinds";
import {
  activeVolumeProfileSummary,
  buildVolumeProfilePlacements,
  computeBarVolumeProfile,
  fromServerVolumeProfile,
  groupBarsByKstSession,
  sliceVisibleBars,
  type LogicalIndexRange,
} from "./volumeProfile";
import {
  drawVolumeProfilePlacement,
  VolumeProfileOverlay,
  type VolumeProfileGeometry,
  type VolumeProfileLayer,
  type VolumeProfilePalette,
} from "./volumeProfilePrimitive";

const mkBar = (t: number, o: number, h: number, l: number, c: number, v: number): Bar => ({ t, o, h, l, c, v });
const kstSec = (iso: string): number => Math.floor(Date.parse(iso) / 1000);

interface RecordedFillRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly fillStyle: string;
  readonly alpha: number;
}

interface RecordedStrokeLine {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly strokeStyle: string;
  readonly alpha: number;
  readonly lineWidth: number;
  readonly dash: readonly number[];
}

function createMockCanvasContext() {
  const fills: RecordedFillRect[] = [];
  const strokes: RecordedStrokeLine[] = [];
  let dash: number[] = [];
  let moveX = 0;
  let moveY = 0;
  let lineX = 0;
  let lineY = 0;

  const state = {
    fillStyle: "",
    strokeStyle: "",
    globalAlpha: 1,
    lineWidth: 1,
  };

  const ctx = {
    get fillStyle() {
      return state.fillStyle;
    },
    set fillStyle(v: string) {
      state.fillStyle = v;
    },
    get strokeStyle() {
      return state.strokeStyle;
    },
    set strokeStyle(v: string) {
      state.strokeStyle = v;
    },
    get globalAlpha() {
      return state.globalAlpha;
    },
    set globalAlpha(v: number) {
      state.globalAlpha = v;
    },
    get lineWidth() {
      return state.lineWidth;
    },
    set lineWidth(v: number) {
      state.lineWidth = v;
    },
    save() {},
    restore() {
      state.globalAlpha = 1;
      dash = [];
    },
    setLineDash(next: number[]) {
      dash = [...next];
    },
    fillRect(x: number, y: number, w: number, h: number) {
      fills.push({ x, y, w, h, fillStyle: state.fillStyle, alpha: state.globalAlpha });
    },
    beginPath() {},
    moveTo(x: number, y: number) {
      moveX = x;
      moveY = y;
    },
    lineTo(x: number, y: number) {
      lineX = x;
      lineY = y;
    },
    stroke() {
      strokes.push({
        x0: moveX,
        y0: moveY,
        x1: lineX,
        y1: lineY,
        strokeStyle: state.strokeStyle,
        alpha: state.globalAlpha,
        lineWidth: state.lineWidth,
        dash: [...dash],
      });
    },
  };

  return { ctx: ctx as unknown as CanvasRenderingContext2D, fills, strokes };
}

const TEST_TOKENS = {
  up: "#FF6B78",
  down: "#5B9BFF",
  text2: "#AAAAAA",
  chartBg: "#0B0B0B",
  ind: {
    "ind-1": "#E3BE76",
    "ind-2": "#B9A6FF",
  },
} as unknown as ThemeTokens;

describe("computeBarVolumeProfile", () => {
  it("computes POC, VAH, VAL, inValueArea flags, and conserves total volume with overlap weighting", () => {
    const bars: Bar[] = [
      mkBar(100, 1000, 1020, 990, 1010, 100),
      mkBar(160, 1010, 1030, 1000, 1020, 500),
      mkBar(220, 1020, 1100, 1020, 1090, 80),
    ];
    const vp = computeBarVolumeProfile(bars, 16, 70);
    expect(vp.bins).toHaveLength(16);
    expect(vp.pocPrice).not.toBeNull();
    expect(vp.vahPrice).not.toBeNull();
    expect(vp.valPrice).not.toBeNull();
    expect(vp.vahPrice!).toBeGreaterThanOrEqual(vp.pocPrice!);
    expect(vp.valPrice!).toBeLessThanOrEqual(vp.pocPrice!);
    expect(vp.totalVol).toBeCloseTo(680, 6);

    const sumTotal = vp.bins.reduce((acc, bin) => acc + bin.totalVol, 0);
    const sumBuySell = vp.bins.reduce((acc, bin) => acc + bin.buyVol + bin.sellVol, 0);
    expect(sumTotal).toBeCloseTo(680, 6);
    expect(sumBuySell).toBeCloseTo(680, 6);

    const vaBins = vp.bins.filter((bin) => bin.inValueArea);
    const outsideBins = vp.bins.filter((bin) => !bin.inValueArea);
    expect(vaBins.length).toBeGreaterThan(0);
    expect(outsideBins.length).toBeGreaterThan(0);
    const vaSum = vaBins.reduce((acc, bin) => acc + bin.totalVol, 0);
    expect(vaSum).toBeGreaterThanOrEqual(vp.totalVol * 0.7 - 1e-6);
    expect(vaBins[0]!.low).toBeCloseTo(vp.valPrice!, 6);
    expect(vaBins[vaBins.length - 1]!.high).toBeCloseTo(vp.vahPrice!, 6);
  });

  it("distributes ranged bar volume proportionally to bin overlap and splits buy/sell delta", () => {
    const bars: Bar[] = [
      mkBar(100, 100, 110, 100, 108, 100),
      mkBar(160, 105, 110, 105, 105, 50),
    ];
    const vp = computeBarVolumeProfile(bars, 2, 70);
    expect(vp.bins).toHaveLength(2);
    expect(vp.bins[0]!.totalVol).toBeCloseTo(50, 6);
    expect(vp.bins[0]!.buyVol).toBeCloseTo(40, 6);
    expect(vp.bins[0]!.sellVol).toBeCloseTo(10, 6);
    expect(vp.bins[1]!.totalVol).toBeCloseTo(100, 6);
    expect(vp.bins[1]!.buyVol).toBeCloseTo(40, 6);
    expect(vp.bins[1]!.sellVol).toBeCloseTo(60, 6);
  });

  it("handles flat price bars cleanly without distorting span", () => {
    const bars: Bar[] = [
      mkBar(100, 50000, 50000, 50000, 50000, 120),
      mkBar(160, 50000, 50000, 50000, 50000, 80),
    ];
    const vp = computeBarVolumeProfile(bars, 16, 70);
    expect(vp.bins).toHaveLength(1);
    expect(vp.bins[0]).toEqual({
      low: 50000,
      high: 50000,
      mid: 50000,
      buyVol: 100,
      sellVol: 100,
      totalVol: 200,
      inValueArea: true,
    });
    expect(vp.pocPrice).toBe(50000);
    expect(vp.vahPrice).toBe(50000);
    expect(vp.valPrice).toBe(50000);
    expect(vp.maxBinVol).toBe(200);
    expect(vp.totalVol).toBe(200);
  });

  it("returns empty result for empty bars or zero volume", () => {
    expect(computeBarVolumeProfile([], 16, 70)).toEqual({
      bins: [],
      pocPrice: null,
      vahPrice: null,
      valPrice: null,
      maxBinVol: 0,
      totalVol: 0,
    });
    const zeroVol = computeBarVolumeProfile([mkBar(100, 100, 110, 90, 105, 0)], 4, 70);
    expect(zeroVol.pocPrice).toBeNull();
    expect(zeroVol.totalVol).toBe(0);
    expect(zeroVol.bins.every((b) => !b.inValueArea)).toBe(true);
  });
});

describe("fromServerVolumeProfile", () => {
  it("maps server VolumeProfilePage with inValueArea flags", () => {
    const res = fromServerVolumeProfile({
      symbol: "005930",
      state: "ready",
      bins: [
        { price: 69900, buyVol: 10, sellVol: 10, totalVol: 20 },
        { price: 70000, buyVol: 60, sellVol: 40, totalVol: 100 },
        { price: 70100, buyVol: 180, sellVol: 120, totalVol: 300 },
        { price: 70200, buyVol: 15, sellVol: 15, totalVol: 30 },
      ],
      pocPrice: 70100,
      vahPrice: 70100,
      valPrice: 70000,
    });
    expect(res.pocPrice).toBe(70100);
    expect(res.maxBinVol).toBe(300);
    expect(res.totalVol).toBe(450);
    expect(res.bins.map((b) => b.inValueArea)).toEqual([false, true, true, false]);
  });
});

describe("sliceVisibleBars and groupBarsByKstSession", () => {
  const bars: Bar[] = [
    mkBar(kstSec("2026-11-09T09:00:00+09:00"), 100, 110, 95, 105, 10),
    mkBar(kstSec("2026-11-09T15:29:00+09:00"), 105, 115, 100, 110, 20),
    mkBar(kstSec("2026-11-09T23:59:00+09:00"), 110, 112, 108, 111, 15),
    mkBar(kstSec("2026-11-10T00:01:00+09:00"), 200, 210, 195, 205, 30),
    mkBar(kstSec("2026-11-10T09:00:00+09:00"), 205, 220, 200, 215, 40),
  ];

  it("slices visible bars with floor/ceil clamping and handles null or off-screen ranges", () => {
    expect(sliceVisibleBars([], { from: 0, to: 5 })).toEqual({ startIdx: 0, endIdx: -1, bars: [] });
    expect(sliceVisibleBars(bars, null)).toEqual({ startIdx: 0, endIdx: 4, bars });
    expect(sliceVisibleBars(bars, { from: 1.7, to: 2.2 })).toEqual({
      startIdx: 1,
      endIdx: 3,
      bars: bars.slice(1, 4),
    });
    expect(sliceVisibleBars(bars, { from: -10, to: 99 })).toEqual({ startIdx: 0, endIdx: 4, bars });
    expect(sliceVisibleBars(bars, { from: 10, to: 20 })).toEqual({ startIdx: 10, endIdx: 4, bars: [] });
  });

  it("groups bars by KST midnight boundary", () => {
    const sessions = groupBarsByKstSession(bars);
    expect(sessions).toHaveLength(2);
    expect(sessions[0]!.startIdx).toBe(0);
    expect(sessions[0]!.endIdx).toBe(2);
    expect(sessions[0]!.bars).toHaveLength(3);
    expect(sessions[1]!.startIdx).toBe(3);
    expect(sessions[1]!.endIdx).toBe(4);
    expect(sessions[1]!.bars).toHaveLength(2);
    expect(sessions[1]!.day).toBe(sessions[0]!.day + 1);
  });
});

describe("buildVolumeProfilePlacements and activeVolumeProfileSummary", () => {
  const day1 = [
    mkBar(kstSec("2026-11-09T09:00:00+09:00"), 1000, 1020, 980, 1010, 500),
    mkBar(kstSec("2026-11-09T09:01:00+09:00"), 1010, 1030, 990, 1020, 500),
    mkBar(kstSec("2026-11-09T09:02:00+09:00"), 1200, 1220, 1180, 1210, 50),
  ];
  const day2 = [
    mkBar(kstSec("2026-11-10T09:00:00+09:00"), 2000, 2020, 1980, 2010, 800),
    mkBar(kstSec("2026-11-10T09:01:00+09:00"), 2010, 2030, 1990, 2020, 200),
  ];
  const allBars = [...day1, ...day2];

  it("computes VRVP strictly from the visible slice", () => {
    const spec: Pick<VolumeProfileSpec, "mode" | "bins" | "valueAreaPct"> = {
      mode: "vrvp",
      bins: 10,
      valueAreaPct: 70,
    };
    const leftOnly = buildVolumeProfilePlacements(allBars, spec, "1m", { from: 0, to: 1 });
    expect(leftOnly).toHaveLength(1);
    expect(leftOnly[0]!.kind).toBe("rightEdge");
    expect(leftOnly[0]!.result.pocPrice!).toBeLessThan(1100);

    const rightOnly = buildVolumeProfilePlacements(allBars, spec, "1m", { from: 3, to: 4 });
    expect(rightOnly).toHaveLength(1);
    expect(rightOnly[0]!.kind).toBe("rightEdge");
    expect(rightOnly[0]!.result.pocPrice!).toBeGreaterThan(1950);
  });

  it("builds full-day session spans for visible intraday sessions and falls back to rightEdge on daily period", () => {
    const spec: Pick<VolumeProfileSpec, "mode" | "bins" | "valueAreaPct"> = {
      mode: "session",
      bins: 10,
      valueAreaPct: 70,
    };
    const partialDay1Visible = buildVolumeProfilePlacements(allBars, spec, "1m", { from: 2, to: 2 });
    expect(partialDay1Visible).toHaveLength(1);
    const placement = partialDay1Visible[0]!;
    expect(placement.kind).toBe("sessionSpan");
    if (placement.kind === "sessionSpan") {
      expect(placement.startIdx).toBe(0);
      expect(placement.endIdx).toBe(2);
      expect(placement.result.totalVol).toBeCloseTo(1050, 6);
      expect(placement.result.pocPrice!).toBeLessThan(1100);
    }

    const dailyFallback = buildVolumeProfilePlacements(allBars, spec, "D", { from: 0, to: 4 });
    expect(dailyFallback).toHaveLength(1);
    expect(dailyFallback[0]!.kind).toBe("rightEdge");
  });

  it("selects active summary for hovered KST session or falls back to last visible session", () => {
    const spec: Pick<VolumeProfileSpec, "mode" | "bins" | "valueAreaPct"> = {
      mode: "session",
      bins: 10,
      valueAreaPct: 70,
    };
    const hoveredDay1 = activeVolumeProfileSummary(allBars, spec, "1m", { from: 0, to: 4 }, day1[1]!.t);
    expect(hoveredDay1?.pocPrice).toBeLessThan(1100);

    const hoveredDay2 = activeVolumeProfileSummary(allBars, spec, "1m", { from: 0, to: 4 }, day2[0]!.t);
    expect(hoveredDay2?.pocPrice).toBeGreaterThan(1950);

    const fallbackVisibleDay1 = activeVolumeProfileSummary(allBars, spec, "1m", { from: 0, to: 2 }, null);
    expect(fallbackVisibleDay1?.pocPrice).toBeLessThan(1100);
  });
});

describe("drawVolumeProfilePlacement and VolumeProfileOverlay", () => {
  const geom: VolumeProfileGeometry = {
    bitmapWidth: 400,
    horizontalPixelRatio: 1,
    verticalPixelRatio: 1,
    barSpacing: 10,
    priceToY: (price) => 300 - (price - 1000),
    indexToX: (index) => 40 + index * 20,
  };

  const bars: Bar[] = [
    mkBar(kstSec("2026-11-09T09:00:00+09:00"), 1000, 1020, 1000, 1018, 100),
    mkBar(kstSec("2026-11-09T09:01:00+09:00"), 1018, 1040, 1010, 1035, 500),
    mkBar(kstSec("2026-11-09T09:02:00+09:00"), 1040, 1100, 1040, 1045, 80),
  ];

  it("draws delta split rects, VA emphasis, solid POC line, and dashed VAH/VAL lines right-aligned", () => {
    const result = computeBarVolumeProfile(bars, 8, 70);
    const { ctx, fills, strokes } = createMockCanvasContext();
    const palette: VolumeProfilePalette = {
      pocColor: "#B9A6FF",
      buyColor: "#FF6B78",
      sellColor: "#5B9BFF",
      showDelta: true,
      preview: false,
    };

    drawVolumeProfilePlacement(ctx, { kind: "rightEdge", result }, geom, palette);

    const buyFills = fills.filter((f) => f.fillStyle === "#FF6B78");
    const sellFills = fills.filter((f) => f.fillStyle === "#5B9BFF");
    expect(buyFills.length).toBeGreaterThan(0);
    expect(sellFills.length).toBeGreaterThan(0);
    expect(buyFills.every((f) => Math.abs(f.x + f.w - 400) < 1e-6)).toBe(true);

    const alphas = [...new Set(fills.map((f) => f.alpha))].sort((a, b) => a - b);
    expect(alphas).toEqual([0.22, 0.56]);

    const dashedLines = strokes.filter((s) => s.dash.length === 2);
    const solidLines = strokes.filter((s) => s.dash.length === 0);
    expect(dashedLines).toHaveLength(2);
    expect(solidLines).toHaveLength(1);
    expect(solidLines[0]!.x0).toBe(0);
    expect(solidLines[0]!.x1).toBe(400);
    expect(solidLines[0]!.strokeStyle).toBe("#B9A6FF");
    expect(solidLines[0]!.alpha).toBe(0.95);
    expect(dashedLines.every((s) => s.x0 === 0 && s.x1 === 400 && s.alpha === 0.6)).toBe(true);
  });

  it("draws single-color bars when showDelta is false and left-anchored session spans", () => {
    const result = computeBarVolumeProfile(bars, 6, 70);
    const { ctx, fills, strokes } = createMockCanvasContext();
    const palette: VolumeProfilePalette = {
      pocColor: "#B9A6FF",
      buyColor: "#FF6B78",
      sellColor: "#5B9BFF",
      showDelta: false,
      preview: true,
    };

    drawVolumeProfilePlacement(
      ctx,
      { kind: "sessionSpan", day: 1, startIdx: 0, endIdx: 2, result },
      geom,
      palette,
    );

    const expectedLeftX = 40 - 5;
    const expectedRightX = 80 + 5;
    expect(fills.length).toBeGreaterThan(0);
    expect(fills.every((f) => f.fillStyle === "#B9A6FF")).toBe(true);
    expect(fills.every((f) => Math.abs(f.x - expectedLeftX) < 1e-6)).toBe(true);
    expect([...new Set(fills.map((f) => f.alpha))].sort((a, b) => a - b)).toEqual([0.18, 0.48]);

    const pocStroke = strokes.find((s) => s.dash.length === 0)!;
    expect(pocStroke.x0).toBe(expectedLeftX);
    expect(pocStroke.x1).toBe(expectedRightX);
    expect(pocStroke.lineWidth).toBe(2);
  });

  it("memoizes placements across unchanged draws and recomputes when visibleLogicalRange changes", () => {
    let currentBars = [
      mkBar(kstSec("2026-11-09T09:00:00+09:00"), 1000, 1010, 990, 1005, 500),
      mkBar(kstSec("2026-11-09T09:01:00+09:00"), 1005, 1015, 995, 1010, 400),
      mkBar(kstSec("2026-11-09T09:02:00+09:00"), 1200, 1200, 1200, 1200, 900),
    ];
    let visibleRange: LogicalIndexRange = { from: 0, to: 1 };
    const layer: VolumeProfileLayer = {
      id: "vp1",
      spec: { kind: "volumeProfile", mode: "vrvp", bins: 8, showDelta: false, valueAreaPct: 70 },
      style: { colors: ["ind-2"], width: 1 },
      preview: false,
    };
    const period: Period = "1m";

    const overlay = new VolumeProfileOverlay({
      bars: () => currentBars,
      tokens: () => TEST_TOKENS,
      period: () => period,
      layers: () => [layer],
    });

    const chart = {
      timeScale: () => ({
        getVisibleLogicalRange: () => visibleRange,
        options: () => ({ barSpacing: 10 }),
        timeToCoordinate: (t: Time) => {
          const idx = currentBars.findIndex((b) => toChartTime(b.t) === t);
          return idx >= 0 ? 40 + idx * 20 : null;
        },
        logicalToCoordinate: (idx: number) => 40 + idx * 20,
      }),
    } as unknown as IChartApi;

    const series = {
      priceToCoordinate: (price: number) => 1500 - price,
    } as unknown as ISeriesApi<SeriesType, Time>;

    const requestUpdate = vi.fn();
    overlay.attached({ chart, series, requestUpdate, horzScaleBehavior: {} as never });
    expect(overlay.paneViews()).toHaveLength(1);
    expect(overlay.paneViews()[0]!.zOrder?.()).toBe("bottom");

    const drawOnce = () => {
      const mock = createMockCanvasContext();
      overlay.paneViews()[0]!.renderer()!.draw({
        useBitmapCoordinateSpace: (fn: (scope: { context: CanvasRenderingContext2D; bitmapSize: { width: number; height: number }; horizontalPixelRatio: number; verticalPixelRatio: number }) => void) => {
          fn({ context: mock.ctx, bitmapSize: { width: 400, height: 600 }, horizontalPixelRatio: 1, verticalPixelRatio: 1 });
        },
        useMediaCoordinateSpace: () => {},
      } as never);
      return mock;
    };

    const first = drawOnce();
    const firstPocY = first.strokes.find((s) => s.dash.length === 0)!.y0;

    const second = drawOnce();
    const secondPocY = second.strokes.find((s) => s.dash.length === 0)!.y0;
    expect(secondPocY).toBe(firstPocY);

    visibleRange = { from: 2, to: 2 };
    const zoomed = drawOnce();
    const zoomedPocY = zoomed.strokes.find((s) => s.dash.length === 0)!.y0;
    expect(zoomedPocY).not.toBe(firstPocY);
    expect(zoomedPocY).toBeCloseTo(1500 - 1200, 0);

    currentBars = [
      currentBars[0]!,
      currentBars[1]!,
      mkBar(kstSec("2026-11-09T09:02:00+09:00"), 1400, 1400, 1400, 1400, 900),
    ];
    const updated = drawOnce();
    const updatedPocY = updated.strokes.find((s) => s.dash.length === 0)!.y0;
    expect(updatedPocY).toBeCloseTo(1500 - 1400, 0);

    overlay.redraw();
    expect(requestUpdate).toHaveBeenCalledTimes(1);

    overlay.detached();
    expect(overlay.paneViews()).toHaveLength(0);
  });

  it("clamps session histogram bars into the visible viewport when session start is scrolled off-screen left", () => {
    const startSec = kstSec("2026-11-09T09:00:00+09:00");
    const bars: Bar[] = Array.from({ length: 390 }, (_, i) =>
      mkBar(startSec + i * 60, 70_000 + (i % 10) * 50, 70_100 + (i % 10) * 50, 69_950 + (i % 10) * 50, 70_050 + (i % 10) * 50, 100),
    );
    const placements = buildVolumeProfilePlacements(
      bars,
      { mode: "session", bins: 16, valueAreaPct: 70 },
      "1m",
      { from: 260, to: 389 },
    );
    expect(placements).toHaveLength(1);
    const mock = createMockCanvasContext();
    drawVolumeProfilePlacement(
      mock.ctx,
      placements[0]!,
      {
        bitmapWidth: 800,
        horizontalPixelRatio: 1,
        verticalPixelRatio: 1,
        barSpacing: 6,
        priceToY: (p) => 71_000 - p,
        indexToX: (idx) => (idx - 260) * 6,
      },
      { pocColor: "#B9A6FF", buyColor: "#FF7272", sellColor: "#6FABFF", showDelta: true, preview: false },
    );
    expect(mock.fills.length).toBeGreaterThan(0);
    const visibleFills = mock.fills.filter((f) => f.x >= 0 && f.x + f.w <= 800 && f.w > 0);
    expect(visibleFills).toHaveLength(mock.fills.length);
  });

  it("ignores an off-screen hoverTime in session mode and summarizes the visible session", () => {
    const day1 = kstSec("2026-11-06T09:00:00+09:00");
    const day2 = kstSec("2026-11-09T09:00:00+09:00");
    const bars: Bar[] = [
      mkBar(day1, 60_000, 60_200, 59_800, 60_100, 500),
      mkBar(day1 + 60, 60_000, 60_200, 59_800, 60_100, 500),
      mkBar(day2, 90_000, 90_200, 89_800, 90_100, 500),
      mkBar(day2 + 60, 90_000, 90_200, 89_800, 90_100, 500),
    ];
    const summary = activeVolumeProfileSummary(
      bars,
      { mode: "session", bins: 10, valueAreaPct: 70 },
      "1m",
      { from: 0, to: 1 },
      bars[bars.length - 1]!.t,
    );
    expect(summary).not.toBeNull();
    expect(summary!.pocPrice!).toBeGreaterThanOrEqual(59_800);
    expect(summary!.pocPrice!).toBeLessThanOrEqual(60_200);
  });
});
