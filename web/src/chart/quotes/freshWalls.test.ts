import type { IChartApi, ISeriesApi, SeriesType, Time } from "lightweight-charts";
import { describe, expect, it, vi } from "vitest";
import type { Bar } from "../../api/generated/Bar";
import type { FreshWall } from "../../api/generated/FreshWall";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { FreshWallDisplay } from "../indicators/kinds";
import { validateNonTechnicalSpec } from "../indicators/validate";
import { readSpecShape } from "../settings";
import type { ThemeTokens } from "../theme";
import { toChartTime } from "../../lib/time";
import { barDates } from "./freshWallFeed";
import {
  absorbMinutes,
  type FreshWallBand,
  FreshWallBook,
  FreshWallOverlay,
  formatWallSummary,
  MIN_WALL_OPACITY,
  projectBandAtCursor,
  sameWall,
  WALL_MATCH_TOLERANCE_MS,
  wallBarSpan,
  wallOpacity,
} from "./freshWalls";

const T0 = Date.parse("2026-11-25T09:00:00+09:00");

const wall = (over: Partial<FreshWall> = {}): FreshWall => ({
  id: 1,
  side: "ask",
  lowWon: 18_370,
  highWon: 18_390,
  bornMs: T0 + 30_000,
  addedFromMs: T0 + 20_000,
  addedToMs: T0 + 20_000,
  qty: 7_000,
  peakQty: 7_000,
  levelMedianQty: 500,
  ...over,
});

const band = (over: Partial<FreshWallBand> = {}): FreshWallBand => ({ ...wall(), endedMs: null, ...over });

describe("FreshWallBook", () => {
  it("matches walls by side, prices, and birth within the tolerance", () => {
    expect(sameWall(band(), band({ bornMs: T0 + 30_000 + WALL_MATCH_TOLERANCE_MS }))).toBe(true);
    expect(sameWall(band(), band({ bornMs: T0 + 30_001 + WALL_MATCH_TOLERANCE_MS }))).toBe(false);
    expect(sameWall(band(), band({ side: "bid" }))).toBe(false);
    expect(sameWall(band(), band({ lowWon: 18_380 }))).toBe(false);
  });

  it("keeps live-only walls when a day is refetched and lets fetched spans replace matching ones", () => {
    const book = new FreshWallBook();
    book.applyChange({ recvMs: T0 + 30_000, kind: "appeared", wall: wall({ id: 9 }) });
    book.applyChange({ recvMs: T0 + 50_000, kind: "appeared", wall: wall({ id: 10, side: "bid", lowWon: 18_300, highWon: 18_300, bornMs: T0 + 50_000 }) });
    book.replaceDay("20261125", [{ wall: wall({ id: 1, bornMs: T0 + 29_000, qty: 5_000 }), endedMs: T0 + 80_000, points: [] }]);
    const bands = book.bands();
    expect(bands).toHaveLength(2);
    expect(bands[0]).toMatchObject({ side: "ask", qty: 5_000, endedMs: T0 + 80_000, bornMs: T0 + 29_000 });
    expect(bands[1]).toMatchObject({ side: "bid", lowWon: 18_300 });
  });

  it("updates quantity, keeps the larger peak and first birth, and closes on ended", () => {
    const book = new FreshWallBook();
    book.replaceDay("20261125", [{ wall: wall(), endedMs: null, points: [] }]);
    book.applyChange({ recvMs: T0 + 60_000, kind: "changed", wall: wall({ id: 4, bornMs: T0 + 33_000, qty: 3_000, peakQty: 3_000 }) });
    expect(book.bands()).toEqual([expect.objectContaining({ qty: 3_000, peakQty: 7_000, bornMs: T0 + 30_000, endedMs: null })]);
    book.applyChange({ recvMs: T0 + 90_000, kind: "ended", wall: wall({ id: 4, bornMs: T0 + 33_000, qty: 0, peakQty: 7_000 }) });
    expect(book.bands()).toEqual([expect.objectContaining({ qty: 0, endedMs: T0 + 90_000 })]);
    expect(book.liveAt(T0 + 60_000, T0 + 120_000)).toHaveLength(1);
    expect(book.liveAt(T0 + 120_000, T0 + 180_000)).toHaveLength(0);
    book.clear();
    expect(book.bands()).toEqual([]);
  });

  it("clamps open walls to the end of their KST date in liveAt and evicts least-recently-used dates", () => {
    const day2Start = Date.parse("2026-11-26T09:00:00+09:00");
    const book = new FreshWallBook(2);
    book.replaceDay("20261125", [{ wall: wall({ bornMs: T0 + 30_000 }), endedMs: null, points: [{ recvMs: T0 + 30_000, qty: 7_000 }] }]);
    expect(book.liveAt(T0 + 60_000, T0 + 120_000)).toHaveLength(1);
    expect(book.liveAt(day2Start, day2Start + 60_000)).toHaveLength(0);

    book.replaceDay("20261126", [{ wall: wall({ id: 2, bornMs: day2Start + 10_000 }), endedMs: null, points: [] }]);
    book.touchDates(["20261125"]);
    const day3Start = Date.parse("2026-11-27T09:00:00+09:00");
    book.replaceDay("20261127", [{ wall: wall({ id: 3, bornMs: day3Start + 10_000 }), endedMs: null, points: [] }]);
    expect(book.bands().map((b) => b.bornMs)).toEqual([T0 + 30_000, day3Start + 10_000]);
  });

  it("projects walls to a tick replay cursor using points without leaking future quantities or endings", () => {
    const spanned = band({
      bornMs: T0 + 30_000,
      endedMs: T0 + 150_000,
      qty: 0,
      peakQty: 12_000,
      points: [
        { recvMs: T0 + 30_000, qty: 7_000 },
        { recvMs: T0 + 90_000, qty: 12_000 },
        { recvMs: T0 + 120_000, qty: 4_000 },
        { recvMs: T0 + 150_000, qty: 0 },
      ],
    });
    expect(projectBandAtCursor(spanned, T0 + 29_999)).toBeNull();
    expect(projectBandAtCursor(spanned, T0 + 60_000)).toMatchObject({ endedMs: null, qty: 7_000, peakQty: 7_000 });
    expect(projectBandAtCursor(spanned, T0 + 130_000)).toMatchObject({ endedMs: null, qty: 4_000, peakQty: 12_000 });
    expect(projectBandAtCursor(spanned, T0 + 150_000)).toMatchObject({ endedMs: T0 + 150_000, qty: 0, peakQty: 12_000 });
  });
});

describe("wall intensity", () => {
  it("measures absorb minutes against turnover and maps them to a bounded log opacity", () => {
    expect(absorbMinutes(band({ peakQty: 10_000, lowWon: 20_000, highWon: 20_000 }), 100_000_000)).toBe(2);
    expect(absorbMinutes(band(), 0)).toBeNull();
    expect(wallOpacity(0, 0.6)).toBe(MIN_WALL_OPACITY);
    expect(wallOpacity(30, 0.6)).toBeCloseTo(0.6);
    expect(wallOpacity(300, 0.6)).toBeCloseTo(0.6);
    expect(wallOpacity(2, 0.6)).toBeGreaterThan(wallOpacity(1, 0.6));
    expect(wallOpacity(null, 0.6)).toBeCloseTo((MIN_WALL_OPACITY + 0.6) / 2);
  });

  it("summarizes a wall with side, prices, peak quantity, and absorb minutes", () => {
    expect(formatWallSummary(band(), 4.25)).toBe("매도벽 18,370~18,390 +7,000 · 4.3분치");
    expect(formatWallSummary(band({ side: "bid", lowWon: 18_300, highWon: 18_300, peakQty: 40_000 }), 12.4)).toBe("매수벽 18,300 +4만 · 12분치");
    expect(formatWallSummary(band(), null)).toBe("매도벽 18,370~18,390 +7,000");
  });
});

describe("wallBarSpan", () => {
  const bars = [0, 1, 2, 3].map((m) => ({ t: (T0 / 1000 + m * 60) as UnixSeconds }));

  it("maps birth and end to the bars that contain them and runs open walls to the last bar", () => {
    expect(wallBarSpan(bars, band({ bornMs: T0 + 70_000, endedMs: T0 + 150_000 }))).toEqual({ start: 1, end: 2 });
    expect(wallBarSpan(bars, band({ bornMs: T0 + 70_000 }))).toEqual({ start: 1, end: 3 });
    expect(wallBarSpan(bars, band({ bornMs: T0 - 600_000, endedMs: T0 + 10_000 }))).toEqual({ start: 0, end: 0 });
    expect(wallBarSpan(bars, band({ bornMs: T0 - 600_000, endedMs: T0 - 60_000 }))).toBeNull();
    expect(wallBarSpan([], band())).toBeNull();
  });

  it("lists each KST date of the bars once", () => {
    const day2 = Date.parse("2026-11-26T09:00:00+09:00") / 1000;
    expect(barDates([...bars, { t: day2 as UnixSeconds }])).toEqual(["20261125", "20261126"]);
  });

  it("clamps open walls to the same KST date and excludes out-of-session and future walls", () => {
    const day1Close = Date.parse("2026-11-25T15:25:00+09:00") / 1000;
    const day1EndBar = Date.parse("2026-11-25T15:30:00+09:00") / 1000;
    const day2Open = Date.parse("2026-11-26T09:00:00+09:00") / 1000;
    const day2Next = Date.parse("2026-11-26T09:05:00+09:00") / 1000;
    const regularBars = [
      { t: (T0 / 1000) as UnixSeconds },
      { t: (T0 / 1000 + 300) as UnixSeconds },
      { t: day1Close as UnixSeconds },
      { t: day1EndBar as UnixSeconds },
      { t: day2Open as UnixSeconds },
      { t: day2Next as UnixSeconds },
    ];

    expect(wallBarSpan(regularBars, band({ bornMs: day1Close * 1000 + 30_000, endedMs: null }), "5m")).toEqual({ start: 2, end: 3 });

    const afterHoursStart = Date.parse("2026-11-25T16:00:00+09:00");
    const afterHoursEnd = Date.parse("2026-11-25T17:00:00+09:00");
    expect(wallBarSpan(regularBars, band({ bornMs: afterHoursStart, endedMs: afterHoursEnd }), "5m")).toBeNull();
    expect(wallBarSpan(regularBars, band({ bornMs: afterHoursStart, endedMs: null }), "5m")).toBeNull();

    const preMarketOnlyStart = Date.parse("2026-11-26T08:10:00+09:00");
    const preMarketOnlyEnd = Date.parse("2026-11-26T08:50:00+09:00");
    expect(wallBarSpan(regularBars, band({ bornMs: preMarketOnlyStart, endedMs: preMarketOnlyEnd }), "5m")).toBeNull();

    const survivingEnd = Date.parse("2026-11-26T09:06:00+09:00");
    expect(wallBarSpan(regularBars, band({ bornMs: preMarketOnlyStart, endedMs: survivingEnd }), "5m")).toEqual({ start: 4, end: 5 });

    const futureBorn = Date.parse("2026-11-26T09:10:00+09:00");
    expect(wallBarSpan(regularBars, band({ bornMs: futureBorn, endedMs: null }), "5m")).toBeNull();
  });
});

describe("freshWall settings", () => {
  const spec = { kind: "freshWall", display: "number", windowMin: 10, showAsk: true, showBid: true, maxOpacity: 0.6 } as const;

  it("reads a saved spec, defaults missing display to number, and rejects invalid values", () => {
    expect(readSpecShape(spec)).toEqual(spec);
    expect(readSpecShape({ kind: "freshWall", windowMin: 10, showAsk: true, showBid: true, maxOpacity: 0.6 })).toEqual(spec);
    expect(readSpecShape({ ...spec, display: "line" })).toEqual({ ...spec, display: "line" });
    expect(readSpecShape({ ...spec, display: "both" })).toEqual({ ...spec, display: "both" });
    expect(readSpecShape({ ...spec, display: "band" })).toBeNull();
    expect(readSpecShape({ ...spec, windowMin: 0 })).toBeNull();
    expect(readSpecShape({ ...spec, windowMin: 121 })).toBeNull();
    expect(readSpecShape({ ...spec, windowMin: 2.5 })).toBeNull();
    expect(readSpecShape({ ...spec, showAsk: "yes" })).toBeNull();
  });

  it("validates the window range and that one side stays visible", () => {
    expect(validateNonTechnicalSpec(spec)).toEqual({ ok: true });
    expect(validateNonTechnicalSpec({ ...spec, windowMin: 200 }).ok).toBe(false);
    expect(validateNonTechnicalSpec({ ...spec, showAsk: false, showBid: false }).ok).toBe(false);
  });
});

describe("FreshWallOverlay", () => {
  const tokens = { down: "#5B9BFF", up: "#FF6B78", fontFamily: "Inter" } as unknown as ThemeTokens;
  const bars: Bar[] = [0, 1, 2].map((m) => ({
    t: (T0 / 1000 + m * 60) as UnixSeconds,
    o: 18_300,
    h: 18_400,
    l: 18_250,
    c: 18_350,
    v: 1_000,
  }));

  function renderOverlay({
    display,
    endedMs = T0 + 130_000,
    visibleRange = { from: 0, to: 2 },
    measuredWidth = 30,
  }: {
    display: FreshWallDisplay;
    endedMs?: number | null;
    visibleRange?: { from: number; to: number };
    measuredWidth?: number;
  }) {
    const coordByChartTime = new Map<number, number>(bars.map((b, i) => [toChartTime(b.t), 100 + i * 20]));
    const overlay = new FreshWallOverlay({
      bars: () => bars,
      tokens: () => tokens,
      period: () => "1m",
      layers: () => [
        {
          spec: { kind: "freshWall", display, windowMin: 10, showAsk: true, showBid: true, maxOpacity: 0.6 },
          style: { colors: ["down", "up"], width: 1 },
          bands: [band({ bornMs: T0 + 10_000, endedMs, lowWon: 18_370, highWon: 18_390, peakQty: 7_000 })],
        },
      ],
    });
    const chart = {
      timeScale: () => ({
        getVisibleLogicalRange: () => visibleRange,
        options: () => ({ barSpacing: 20 }),
        timeToCoordinate: (time: Time) => coordByChartTime.get(Number(time)) ?? null,
      }),
    } as unknown as IChartApi;
    const series = {
      priceToCoordinate: (price: number) => (price === 18_390 ? 50 : price === 18_370 ? 80 : null),
    } as unknown as ISeriesApi<SeriesType, Time>;

    overlay.attached({ chart, series, requestUpdate: () => {}, horzScaleBehavior: {} as never });

    const fillTextSnapshot: { fillStyle: string; globalAlpha: number; font: string; textBaseline: string }[] = [];
    const fillRect = vi.fn();
    const strokeRect = vi.fn();
    const beginPath = vi.fn();
    const moveTo = vi.fn();
    const lineTo = vi.fn();
    const stroke = vi.fn();
    const arc = vi.fn();
    const fill = vi.fn();
    const fillText = vi.fn(() => {
      fillTextSnapshot.push({
        fillStyle: context.fillStyle,
        globalAlpha: context.globalAlpha,
        font: context.font,
        textBaseline: context.textBaseline,
      });
    });
    const context = {
      save: vi.fn(),
      restore: vi.fn(),
      fillRect,
      strokeRect,
      beginPath,
      moveTo,
      lineTo,
      stroke,
      arc,
      fill,
      fillText,
      measureText: vi.fn(() => ({ width: measuredWidth })),
      font: "",
      textBaseline: "",
      fillStyle: "",
      strokeStyle: "",
      globalAlpha: 1,
      lineWidth: 1,
    };

    const view = overlay.paneViews()[0]!;
    view.renderer()!.draw({
      useBitmapCoordinateSpace: (cb: (scope: { context: unknown; horizontalPixelRatio: number; verticalPixelRatio: number }) => void) =>
        cb({ context, horizontalPixelRatio: 2, verticalPixelRatio: 2 }),
    } as never);

    return { context, fillRect, strokeRect, beginPath, moveTo, lineTo, stroke, arc, fill, fillText, fillTextSnapshot };
  }

  it("draws only the +qty label in number mode", () => {
    const draw = renderOverlay({ display: "number" });
    expect(draw.fillRect).not.toHaveBeenCalled();
    expect(draw.strokeRect).not.toHaveBeenCalled();
    expect(draw.stroke).not.toHaveBeenCalled();
    expect(draw.arc).not.toHaveBeenCalled();
    expect(draw.fillText).toHaveBeenCalledTimes(1);
    expect(draw.fillText).toHaveBeenCalledWith("+7,000", 186, 94);
    expect(draw.fillTextSnapshot).toEqual([
      { fillStyle: "#5B9BFF", globalAlpha: 1, font: "600 20px Inter", textBaseline: "bottom" },
    ]);
  });

  it("pins the +qty label to the left visible edge when a wall starts before from and draws a marker when narrower than the label", () => {
    const clippedLeft = renderOverlay({ display: "number", visibleRange: { from: 1, to: 2 } });
    expect(clippedLeft.fillText).toHaveBeenCalledTimes(1);
    expect(clippedLeft.fillText).toHaveBeenCalledWith("+7,000", 226, 94);
    expect(clippedLeft.arc).not.toHaveBeenCalled();

    const narrow = renderOverlay({ display: "number", measuredWidth: 109 });
    expect(narrow.fillText).not.toHaveBeenCalled();
    expect(narrow.stroke).toHaveBeenCalledTimes(1);
    expect(narrow.arc).toHaveBeenCalledTimes(1);
    expect(narrow.fill).toHaveBeenCalledTimes(1);
  });

  it("draws only the band and end line in line mode", () => {
    const ended = renderOverlay({ display: "line" });
    expect(ended.fillRect).toHaveBeenCalledWith(180, 96, 120, 68);
    expect(ended.strokeRect).toHaveBeenCalledWith(180, 96, 120, 68);
    expect(ended.beginPath).toHaveBeenCalledTimes(1);
    expect(ended.moveTo).toHaveBeenCalledWith(300, 96);
    expect(ended.lineTo).toHaveBeenCalledWith(300, 164);
    expect(ended.stroke).toHaveBeenCalledTimes(1);
    expect(ended.fillText).not.toHaveBeenCalled();

    const open = renderOverlay({ display: "line", endedMs: null });
    expect(open.fillRect).toHaveBeenCalledTimes(1);
    expect(open.strokeRect).toHaveBeenCalledTimes(1);
    expect(open.stroke).not.toHaveBeenCalled();
    expect(open.fillText).not.toHaveBeenCalled();
  });

  it("draws both the band and the +qty label in both mode", () => {
    const draw = renderOverlay({ display: "both" });
    expect(draw.fillRect).toHaveBeenCalledWith(180, 96, 120, 68);
    expect(draw.strokeRect).toHaveBeenCalledWith(180, 96, 120, 68);
    expect(draw.stroke).toHaveBeenCalledTimes(1);
    expect(draw.fillText).toHaveBeenCalledWith("+7,000", 186, 94);
  });
});
