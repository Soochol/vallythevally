// @vitest-environment happy-dom
import { describe, expect, test } from "vitest";
import type { ISeriesApi, SeriesAttachedParameter, SeriesType, Time } from "lightweight-charts";
import { PALETTE_HEX } from "../lib/colors";
import { buildRenderedDayLevels, DEFAULT_DAY_LEVELS, EMPTY_DAY_LEVEL_PRICES } from "./dayLevels";
import { DayLevelsPrimitive } from "./dayLevelsPrimitive";

interface CanvasCall {
  readonly op: string;
  readonly args: readonly unknown[];
  readonly strokeStyle: string;
  readonly fillStyle: string;
  readonly lineWidth: number;
  readonly dash: readonly number[];
  readonly font: string;
  readonly textAlign: string;
}

function makeMockCanvas() {
  const calls: CanvasCall[] = [];
  let strokeStyle = "";
  let fillStyle = "";
  let lineWidth = 1;
  let dash: number[] = [];
  let font = "";
  let textAlign = "left";
  const stack: { strokeStyle: string; fillStyle: string; lineWidth: number; dash: number[]; font: string; textAlign: string }[] = [];
  const record = (op: string, ...args: unknown[]) => {
    calls.push({ op, args, strokeStyle, fillStyle, lineWidth, dash: [...dash], font, textAlign });
  };
  const context = {
    get strokeStyle() { return strokeStyle; },
    set strokeStyle(v: string) { strokeStyle = v; },
    get fillStyle() { return fillStyle; },
    set fillStyle(v: string) { fillStyle = v; },
    get lineWidth() { return lineWidth; },
    set lineWidth(v: number) { lineWidth = v; },
    get font() { return font; },
    set font(v: string) { font = v; },
    get textAlign() { return textAlign; },
    set textAlign(v: string) { textAlign = v; },
    textBaseline: "alphabetic",
    save: () => { stack.push({ strokeStyle, fillStyle, lineWidth, dash: [...dash], font, textAlign }); },
    restore: () => {
      const top = stack.pop();
      if (!top) return;
      strokeStyle = top.strokeStyle;
      fillStyle = top.fillStyle;
      lineWidth = top.lineWidth;
      dash = top.dash;
      font = top.font;
      textAlign = top.textAlign;
    },
    setLineDash: (next: number[]) => { dash = [...next]; },
    beginPath: () => { record("beginPath"); },
    closePath: () => { record("closePath"); },
    moveTo: (x: number, y: number) => { record("moveTo", x, y); },
    lineTo: (x: number, y: number) => { record("lineTo", x, y); },
    quadraticCurveTo: (cpx: number, cpy: number, x: number, y: number) => { record("quadraticCurveTo", cpx, cpy, x, y); },
    stroke: () => { record("stroke"); },
    fill: () => { record("fill"); },
    fillText: (text: string, x: number, y: number) => { record("fillText", text, x, y); },
  } as unknown as CanvasRenderingContext2D;

  const target = (width = 400, height = 200, dpr = 2) => ({
    useBitmapCoordinateSpace: (cb: (scope: {
      context: CanvasRenderingContext2D;
      bitmapSize: { width: number; height: number };
      mediaSize: { width: number; height: number };
      horizontalPixelRatio: number;
      verticalPixelRatio: number;
    }) => void) => {
      cb({
        context,
        bitmapSize: { width: width * dpr, height: height * dpr },
        mediaSize: { width, height },
        horizontalPixelRatio: dpr,
        verticalPixelRatio: dpr,
      });
    },
  });

  return { calls, target };
}

function attachPrimitive(primitive: DayLevelsPrimitive, priceToY: (price: number) => number | null) {
  let updates = 0;
  const series = {
    priceToCoordinate: (price: number) => priceToY(price),
  } as unknown as ISeriesApi<SeriesType, Time>;
  primitive.attached({
    chart: {} as SeriesAttachedParameter<Time>["chart"],
    series,
    requestUpdate: () => { updates += 1; },
    horzScaleBehavior: {} as SeriesAttachedParameter<Time>["horzScaleBehavior"],
  });
  return { getUpdates: () => updates };
}

describe("DayLevelsPrimitive", () => {
  const tokens = {
    pal: PALETTE_HEX.dark,
    chartBg: "#15181C",
    text: "#ECEEF1",
    fontFamily: "Pretendard, sans-serif",
    fontSize: 12,
  };

  test("draws full-width lines with dash/width scaling, skips out-of-range lines, and syncs host dataset", () => {
    const el = document.createElement("div");
    const primitive = new DayLevelsPrimitive(el);
    const { getUpdates } = attachPrimitive(primitive, (price) => {
      if (price === 72_000) return 40;
      if (price === 71_000) return 100;
      if (price === 90_000) return -10;
      return null;
    });

    const settings = {
      ...DEFAULT_DAY_LEVELS,
      showAxisLabels: true,
      fitToScale: false,
      lines: {
        ...DEFAULT_DAY_LEVELS.lines,
        todayHigh: { on: true, color: "pal-orange-base" as const, width: 2 as const, dash: "solid" as const },
        prevHigh: { on: true, color: "pal-sky-base" as const, width: 1 as const, dash: "dashed" as const },
        prevBase: { on: true, color: "pal-yellow-base" as const, width: 1 as const, dash: "dotted" as const },
      },
    };
    const rendered = buildRenderedDayLevels(
      settings,
      { ...EMPTY_DAY_LEVEL_PRICES, todayHigh: 72_000, prevHigh: 71_000, prevBase: 90_000 },
      tokens,
    );
    primitive.setState({
      rendered,
      showAxisLabels: true,
      fitToScale: false,
      isIndex: false,
      tokens,
    });

    expect(getUpdates()).toBe(1);
    expect(primitive.autoscaleInfo()).toBeNull();
    expect(JSON.parse(el.dataset.dayLevels!)).toHaveLength(3);
    expect(JSON.parse(el.dataset.dayLevelLabels!)).toHaveLength(3);
    expect(el.dataset.dayLevelFit).toBeUndefined();

    const canvas = makeMockCanvas();
    const paneView = primitive.paneViews()[0]!;
    expect(paneView.zOrder?.()).toBe("normal");
    paneView.renderer()!.draw(canvas.target(400, 200, 2) as never);

    const strokes = canvas.calls.filter((call) => call.op === "stroke");
    expect(strokes).toHaveLength(2);
    expect(strokes[0]).toMatchObject({ strokeStyle: PALETTE_HEX.dark["pal-orange-base"], lineWidth: 4, dash: [] });
    expect(strokes[1]).toMatchObject({ strokeStyle: PALETTE_HEX.dark["pal-sky-base"], lineWidth: 2, dash: [12, 8] });

    const lineTos = canvas.calls.filter((call) => call.op === "lineTo");
    expect(lineTos.map((call) => call.args[0])).toEqual([800, 800]);

    const texts = canvas.calls.filter((call) => call.op === "fillText");
    expect(texts.map((call) => [call.args[0], call.args[1], call.fillStyle])).toEqual([
      ["당일 고", 12, PALETTE_HEX.dark["pal-orange-base"]],
      ["전일 고", 12, PALETTE_HEX.dark["pal-sky-base"]],
    ]);
  });

  test("priceAxisPaneViews separates overlapping price pills and formats index vs stock prices", () => {
    const primitive = new DayLevelsPrimitive();
    attachPrimitive(primitive, (price) => (price === 2500.5 ? 50 : 54));

    const settings = {
      ...DEFAULT_DAY_LEVELS,
      showAxisLabels: true,
      fitToScale: true,
      lines: {
        ...DEFAULT_DAY_LEVELS.lines,
        todayHigh: { on: true, color: "pal-red-base" as const, width: 1 as const, dash: "solid" as const },
        prevBase: { on: true, color: "pal-yellow-base" as const, width: 1 as const, dash: "dotted" as const },
      },
    };
    const rendered = buildRenderedDayLevels(
      settings,
      { ...EMPTY_DAY_LEVEL_PRICES, todayHigh: 2500.5, prevBase: 2498.25 },
      tokens,
    );
    primitive.setState({
      rendered,
      showAxisLabels: true,
      fitToScale: true,
      isIndex: true,
      tokens,
    });

    expect(primitive.autoscaleInfo()).toEqual({ priceRange: { minValue: 2498.25, maxValue: 2500.5 } });

    const canvas = makeMockCanvas();
    const axisView = primitive.priceAxisPaneViews()[0]!;
    expect(axisView.zOrder?.()).toBe("normal");
    axisView.renderer()!.draw(canvas.target(72, 200, 1) as never);

    const texts = canvas.calls.filter((call) => call.op === "fillText");
    expect(texts.map((call) => call.args[0])).toEqual(["2,500.50", "2,498.25"]);
    const y0 = texts[0]!.args[2] as number;
    const y1 = texts[1]!.args[2] as number;
    expect(y1 - y0).toBeGreaterThanOrEqual(17);
  });

  test("clear removes dataset attributes and disables autoscaleInfo", () => {
    const el = document.createElement("div");
    const primitive = new DayLevelsPrimitive(el);
    attachPrimitive(primitive, () => 80);

    const settings = {
      ...DEFAULT_DAY_LEVELS,
      showAxisLabels: true,
      fitToScale: true,
      lines: {
        ...DEFAULT_DAY_LEVELS.lines,
        todayOpen: { on: true, color: "pal-gray-6" as const, width: 1 as const, dash: "solid" as const },
      },
    };
    primitive.setState({
      rendered: buildRenderedDayLevels(settings, { ...EMPTY_DAY_LEVEL_PRICES, todayOpen: 70_000 }, tokens),
      showAxisLabels: true,
      fitToScale: true,
      isIndex: false,
      tokens,
    });
    expect(el.dataset.dayLevelFit).toBe("true");
    primitive.clear();
    expect(el.dataset.dayLevels).toBeUndefined();
    expect(el.dataset.dayLevelLabels).toBeUndefined();
    expect(el.dataset.dayLevelFit).toBeUndefined();
    expect(primitive.autoscaleInfo()).toBeNull();
  });

  test("clamps clustered price-axis pills near the bottom edge inside pane height", () => {
    const primitive = new DayLevelsPrimitive();
    attachPrimitive(primitive, (price) => (price === 70_200 ? 190 : price === 70_100 ? 193 : 196));

    const settings = {
      ...DEFAULT_DAY_LEVELS,
      showAxisLabels: true,
      lines: {
        ...DEFAULT_DAY_LEVELS.lines,
        todayHigh: { on: true, color: "pal-orange-base" as const, width: 1 as const, dash: "solid" as const },
        todayOpen: { on: true, color: "pal-gray-6" as const, width: 1 as const, dash: "solid" as const },
        prevBase: { on: true, color: "pal-yellow-base" as const, width: 1 as const, dash: "dotted" as const },
      },
    };
    const rendered = buildRenderedDayLevels(
      settings,
      { ...EMPTY_DAY_LEVEL_PRICES, todayHigh: 70_200, todayOpen: 70_100, prevBase: 70_000 },
      tokens,
    );
    primitive.setState({ rendered, showAxisLabels: true, fitToScale: false, isIndex: false, tokens });

    const canvas = makeMockCanvas();
    primitive.priceAxisPaneViews()[0]!.renderer()!.draw(canvas.target(72, 200, 1) as never);
    const ys = canvas.calls.filter((call) => call.op === "fillText").map((call) => call.args[2] as number);
    expect(ys).toHaveLength(3);
    for (const y of ys) {
      expect(y).toBeGreaterThanOrEqual(8);
      expect(y).toBeLessThanOrEqual(192);
    }
    expect(ys[1]! - ys[0]!).toBeGreaterThanOrEqual(17);
    expect(ys[2]! - ys[1]!).toBeGreaterThanOrEqual(17);
  });
});
