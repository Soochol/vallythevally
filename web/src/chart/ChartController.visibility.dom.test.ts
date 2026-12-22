// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { BarsQuery, JumpQuery } from "../api/bars";
import type { Bar } from "../api/generated/Bar";
import type { BarsPage } from "../api/generated/BarsPage";
import type { JumpBarsPage } from "../api/generated/JumpBarsPage";
import type { Period } from "../api/generated/Period";
import { shownVenue } from "../lib/venue";
import { installDomShims, resetDomAfterEach } from "../test/domSetup";
import { barInterval, type PointedBar } from "./crosshairSync";
import { SAVED_CHART_BASE_SETTINGS } from "./settings";
import { readThemeTokens } from "./theme";
import { toChartTime } from "../lib/time";

interface CrosshairMoveArg {
  time?: number;
  point?: { x: number; y: number };
  sourceEvent?: unknown;
}

let crosshairListener: ((param: CrosshairMoveArg) => void) | null = null;

vi.mock("lightweight-charts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("lightweight-charts")>();
  return {
    ...actual,
    createChart: (el: HTMLElement) => {
      const chartEl = document.createElement("div");
      el.append(chartEl);
      let chartOptions = {
        handleScroll: true,
        handleScale: true,
        layout: { fontSize: 12 },
        rightPriceScale: { minimumWidth: 72 },
        leftPriceScale: { minimumWidth: 72 },
      };
      const priceScale = {
        width: () => chartOptions.rightPriceScale.minimumWidth,
        applyOptions: () => {},
        options: () => ({ mode: 0, autoScale: true, invertScale: false, scaleMargins: { top: 0.08, bottom: 0.08 } }),
        getVisibleRange: () => ({ from: 100, to: 200 }),
      };
      const pane = {
        setPreserveEmptyPane: () => {},
        setStretchFactor: () => {},
        getSeries: () => [],
        attachPrimitive: () => {},
        detachPrimitive: () => {},
        getHeight: () => 400,
        getHTMLElement: () => el,
        priceScale: () => priceScale,
      };
      const timeScale = {
        getVisibleLogicalRange: () => ({ from: 0, to: 10 }),
        setVisibleLogicalRange: () => {},
        subscribeVisibleLogicalRangeChange: () => {},
        subscribeSizeChange: () => {},
        width: () => 600,
        height: () => 24,
        options: () => ({ barSpacing: 8, rightBarStaysOnScroll: true }),
        applyOptions: () => {},
        timeToCoordinate: () => 100,
        logicalToCoordinate: () => 100,
        coordinateToTime: () => null,
        timeToIndex: () => 0,
        scrollPosition: () => 0,
        scrollToPosition: () => {},
      };
      const makeSeries = () => ({
        setData: () => {},
        update: () => {},
        applyOptions: () => {},
        priceFormatter: () => ({ format: String }),
        priceScale: () => priceScale,
        getPane: () => pane,
        dataByIndex: () => null,
        barsInLogicalRange: () => null,
        priceToCoordinate: () => 100,
        createPriceLine: () => ({}),
        removePriceLine: () => {},
        attachPrimitive: () => {},
        detachPrimitive: () => {},
        seriesOrder: () => 0,
        setSeriesOrder: () => {},
      });
      return {
        chartElement: () => chartEl,
        panes: () => [pane],
        addSeries: makeSeries,
        addCustomSeries: makeSeries,
        removeSeries: () => {},
        batchData: (change: () => void) => change(),
        applyOptions: (next: Partial<typeof chartOptions>) => { chartOptions = { ...chartOptions, ...next }; },
        options: () => chartOptions,
        priceScale: () => priceScale,
        timeScale: () => timeScale,
        subscribeCrosshairMove: (cb: (param: CrosshairMoveArg) => void) => {
          crosshairListener = cb;
        },
        takeScreenshot: () => document.createElement("canvas"),
        remove: () => { chartEl.remove(); },
      };
    },
  };
});

import { type CellView, ChartController } from "./ChartController";

const kst = (iso: string) => Date.parse(`${iso}+09:00`) / 1000;
const bar = (t: number, price = 70_000): Bar => ({ t, o: price, h: price + 100, l: price - 100, c: price, v: 100 });
const pageOf = (period: Period, bars: Bar[]): BarsPage => ({
  symbol: "005930",
  venue: "combined",
  period,
  bars,
  current: null,
  nextBefore: null,
  seq: null,
});

function flush() {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  crosshairListener = null;
  installDomShims();
  Object.defineProperty(document, "fonts", {
    value: { addEventListener: () => {}, removeEventListener: () => {}, ready: new Promise(() => {}) },
    configurable: true,
  });
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => Number(setTimeout(() => cb(performance.now()), 0)));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
});

afterEach(() => {
  vi.restoreAllMocks();
});

resetDomAfterEach();

describe("ChartController elVisible recovery without resize", () => {
  test("setActive and pointerenter refresh elVisible so emitPointedBar works after visibility changes without ResizeObserver", async () => {
    let visible = false;
    const el = document.createElement("div");
    Object.defineProperty(el, "clientWidth", { value: 800, configurable: true });
    Object.defineProperty(el, "clientHeight", { value: 400, configurable: true });
    Object.defineProperty(el, "checkVisibility", { value: () => visible, configurable: true });
    document.body.append(el);

    const normal: { q: BarsQuery; resolve: (value: BarsPage) => void }[] = [];
    const controller = new ChartController(el, {
      tokens: readThemeTokens(),
      onStatus: () => {},
      fetchPage: (q) => new Promise((resolve) => { normal.push({ q, resolve }); }),
      fetchJump: (_q: JumpQuery) => new Promise<JumpBarsPage>(() => {}),
      indicators: () => ({ chart: 1, post: () => {}, close: () => {} }),
    });

    const pointed: { bar: PointedBar; close: number | null }[] = [];
    controller.subscribePointedBar((nextBar, close) => {
      pointed.push({ bar: nextBar, close });
    });

    const t0 = kst("2026-11-23T09:00:00");
    const view: CellView = {
      symbol: "005930",
      venue: shownVenue("005930", "combined", undefined),
      period: "5m",
      settings: { ...SAVED_CHART_BASE_SETTINGS, visibleBars: 10 },
      info: undefined,
      keepDateOnPeriodChange: false,
    };
    controller.apply(view);
    normal.shift()!.resolve(pageOf("5m", [bar(t0, 71_200)]));
    await flush();

    visible = true;
    crosshairListener!({ time: toChartTime(t0), point: { x: 100, y: 100 }, sourceEvent: new MouseEvent("mousemove") });
    expect(pointed.at(-1)).toEqual({ bar: null, close: null });

    controller.setActive(true);
    crosshairListener!({ time: toChartTime(t0), point: { x: 100, y: 100 }, sourceEvent: new MouseEvent("mousemove") });
    expect(pointed.at(-1)).toEqual({ bar: barInterval(t0, "5m"), close: 71_200 });

    visible = false;
    controller.setActive(false);
    expect(pointed.at(-1)).toEqual({ bar: null, close: null });
    crosshairListener!({ time: toChartTime(t0), point: { x: 100, y: 100 }, sourceEvent: new MouseEvent("mousemove") });
    expect(pointed.at(-1)).toEqual({ bar: null, close: null });

    visible = true;
    el.dispatchEvent(new Event("pointerenter"));
    crosshairListener!({ time: toChartTime(t0), point: { x: 100, y: 100 }, sourceEvent: new MouseEvent("mousemove") });
    expect(pointed.at(-1)).toEqual({ bar: barInterval(t0, "5m"), close: 71_200 });

    controller.dispose();
  });

  test("마지막 봉 오른쪽 빈 자리만 afterLastBar로 알리고 왼쪽 빈 자리와 차트 밖은 알리지 않는다", async () => {
    const el = document.createElement("div");
    Object.defineProperty(el, "clientWidth", { value: 800, configurable: true });
    Object.defineProperty(el, "clientHeight", { value: 400, configurable: true });
    Object.defineProperty(el, "checkVisibility", { value: () => true, configurable: true });
    document.body.append(el);
    const normal: ((value: BarsPage) => void)[] = [];
    const controller = new ChartController(el, {
      tokens: readThemeTokens(),
      onStatus: () => {},
      fetchPage: () => new Promise((resolve) => { normal.push(resolve); }),
      fetchJump: () => new Promise<JumpBarsPage>(() => {}),
      indicators: () => ({ chart: 1, post: () => {}, close: () => {} }),
    });
    const pointed: { bar: PointedBar; afterLastBar: boolean }[] = [];
    controller.subscribePointedBar((nextBar, _close, afterLastBar) => {
      pointed.push({ bar: nextBar, afterLastBar });
    });
    const sourceEvent = new MouseEvent("mousemove");
    const t0 = kst("2026-11-23T09:00:00");
    controller.apply({
      symbol: "005930",
      venue: shownVenue("005930", "combined", undefined),
      period: "5m",
      settings: { ...SAVED_CHART_BASE_SETTINGS, visibleBars: 10 },
      info: undefined,
      keepDateOnPeriodChange: false,
    });
    crosshairListener!({ point: { x: 140, y: 100 }, sourceEvent });
    expect(pointed.at(-1)).toEqual({ bar: null, afterLastBar: false });
    normal.shift()!(pageOf("5m", [bar(t0, 71_200)]));
    await flush();
    controller.setActive(true);

    crosshairListener!({ time: toChartTime(t0), point: { x: 103, y: 100 }, sourceEvent });
    expect(pointed.at(-1)).toEqual({ bar: barInterval(t0, "5m"), afterLastBar: false });
    crosshairListener!({ point: { x: 140, y: 100 }, sourceEvent });
    expect(pointed.at(-1)).toEqual({ bar: null, afterLastBar: true });
    crosshairListener!({ time: toChartTime(t0 + 300), point: { x: 108, y: 100 }, sourceEvent });
    expect(pointed.at(-1)).toEqual({ bar: null, afterLastBar: true });
    crosshairListener!({ point: { x: 60, y: 100 }, sourceEvent });
    expect(pointed.at(-1)).toEqual({ bar: null, afterLastBar: false });
    crosshairListener!({ sourceEvent });
    expect(pointed.at(-1)).toEqual({ bar: null, afterLastBar: false });

    controller.dispose();
  });
});
