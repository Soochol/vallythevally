// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { BarsQuery, JumpQuery } from "../api/bars";
import type { Bar } from "../api/generated/Bar";
import type { BarsPage } from "../api/generated/BarsPage";
import type { JumpBarsPage } from "../api/generated/JumpBarsPage";
import type { Period } from "../api/generated/Period";
import type { MarketSocketLike, SubEvent } from "../api/socket";
import { shownVenue } from "../lib/venue";
import { installDomShims, resetDomAfterEach } from "../test/domSetup";
import { DEFAULT_CHART_SETTINGS } from "./settings";
import { readThemeTokens } from "./theme";

let fakeTimes: number[] = [];
let fakeRange: { from: number; to: number } | null = null;
let rangeListeners: (() => void)[] = [];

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
        applyOptions: (next: { minimumWidth?: number }) => {
          if (next.minimumWidth !== undefined) chartOptions.rightPriceScale.minimumWidth = next.minimumWidth;
        },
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
        getVisibleLogicalRange: () => fakeRange,
        setVisibleLogicalRange: (range: { from: number; to: number }) => {
          fakeRange = range;
          for (const listener of rangeListeners) listener();
        },
        subscribeVisibleLogicalRangeChange: (cb: () => void) => { rangeListeners.push(cb); },
        subscribeSizeChange: () => {},
        width: () => 600,
        height: () => 24,
        options: () => ({ barSpacing: 8, rightBarStaysOnScroll: true }),
        applyOptions: () => {},
        timeToCoordinate: (time: number) => {
          const idx = fakeTimes.indexOf(time);
          return idx >= 0 ? idx * 8 : null;
        },
        logicalToCoordinate: (index: number) => (index >= 0 && index < fakeTimes.length ? index * 8 : null),
        coordinateToLogical: (coord: number) => coord / 8,
        coordinateToTime: (coord: number) => (coord >= 0 && coord < fakeTimes.length ? fakeTimes[coord]! : null),
        timeToIndex: (time: number) => {
          const idx = fakeTimes.indexOf(time);
          return idx >= 0 ? idx : null;
        },
        scrollPosition: () => 0,
        scrollToPosition: () => {},
      };
      const makeSeries = (isMain: boolean) => ({
        setData: (data: readonly { time: number }[]) => {
          if (isMain) fakeTimes = data.map((d) => d.time);
        },
        update: (bar: { time: number }) => {
          if (isMain && fakeTimes.at(-1) !== bar.time) fakeTimes.push(bar.time);
        },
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
        addSeries: (def: unknown) => makeSeries(def === actual.CandlestickSeries),
        addCustomSeries: () => makeSeries(false),
        removeSeries: () => {},
        applyOptions: (next: Partial<typeof chartOptions>) => { chartOptions = { ...chartOptions, ...next }; },
        options: () => chartOptions,
        priceScale: () => priceScale,
        timeScale: () => timeScale,
        subscribeCrosshairMove: () => {},
        takeScreenshot: () => document.createElement("canvas"),
        remove: () => { chartEl.remove(); },
      };
    },
  };
});

import { type CellView, ChartController } from "./ChartController";

const kst = (iso: string) => Date.parse(`${iso}+09:00`) / 1000;
const dayBar = (date: string, price = 70_000): Bar => ({
  t: kst(`${date}T00:00:00`),
  o: price,
  h: price + 500,
  l: price - 500,
  c: price,
  v: 1000,
});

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

function createHarness() {
  const el = document.createElement("div");
  Object.defineProperty(el, "clientWidth", { value: 800, configurable: true });
  Object.defineProperty(el, "clientHeight", { value: 400, configurable: true });
  document.body.append(el);

  const normal: { q: BarsQuery; resolve: (value: BarsPage) => void }[] = [];
  const subListeners = new Set<(event: SubEvent) => void>();
  const socket: MarketSocketLike = {
    subscribe: (_key, listener) => {
      subListeners.add(listener);
      return () => { subListeners.delete(listener); };
    },
    subscribeFeed: () => () => {},
    watch: () => () => {},
    setWatch: () => {},
    onQuotes: () => () => {},
  };

  const controller = new ChartController(el, {
    tokens: readThemeTokens(),
    onStatus: () => {},
    fetchPage: (q) => new Promise((resolve) => { normal.push({ q, resolve }); }),
    fetchJump: (_q: JumpQuery) => new Promise<JumpBarsPage>(() => {}),
    socket,
    indicators: () => ({ chart: 1, post: () => {}, close: () => {} }),
  });

  const view: CellView = {
    symbol: "005930",
    venue: shownVenue("005930", "combined", undefined),
    period: "D",
    settings: { ...DEFAULT_CHART_SETTINGS, visibleBars: 10 },
    info: undefined,
    keepDateOnPeriodChange: true,
  };

  const emitLive = (event: SubEvent) => {
    for (const listener of subListeners) listener(event);
  };

  return { controller, normal, view, emitLive };
}

beforeEach(() => {
  fakeTimes = [];
  fakeRange = null;
  rangeListeners = [];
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

describe("ChartController 첫 실시간 봉 뷰포트 알림", () => {
  test("빈 차트가 첫 실시간 봉을 받으면 초기 범위 적용과 ready 전환 뒤에 뷰포트 구독자를 깨운다", async () => {
    const h = createHarness();
    h.controller.apply(h.view);
    h.normal.shift()!.resolve(pageOf("D", []));
    await flush();

    expect(h.controller.viewportSnapshot()?.ready).toBe(false);
    expect(fakeRange).toBeNull();

    const observed: { ready: boolean; barCount: number; range: { from: number; to: number } | null }[] = [];
    let pendingFocusWoke = false;
    h.controller.subscribeViewport(() => {
      const snap = h.controller.viewportSnapshot();
      if (!snap) return;
      observed.push({ ready: snap.ready, barCount: snap.bars.length, range: fakeRange ? { ...fakeRange } : null });
      if (!pendingFocusWoke && snap.ready && snap.bars.length > 0 && fakeRange !== null) {
        pendingFocusWoke = true;
        h.controller.focusVisibleRange(0, 5);
      }
    });

    const firstBar = dayBar("2026-11-10", 70_000);
    h.emitLive({ type: "bar", sub: "sub-1", seq: 1, bar: firstBar });
    await flush();

    expect(pendingFocusWoke).toBe(true);
    expect(observed.some((entry) => entry.ready && entry.barCount === 1 && entry.range !== null)).toBe(true);
    expect(fakeRange).toEqual({ from: 0, to: 5 });

    observed.length = 0;
    h.emitLive({ type: "bar", sub: "sub-1", seq: 2, bar: { ...firstBar, c: 70_400, h: 70_600 } });
    await flush();
    expect(observed).toHaveLength(0);

    h.emitLive({ type: "confirmed", sub: "sub-1", seq: 3, bar: { ...firstBar, c: 70_500, h: 70_600 } });
    await flush();
    expect(observed).toHaveLength(0);

    h.emitLive({ type: "bar", sub: "sub-1", seq: 4, bar: dayBar("2026-11-11", 71_000) });
    await flush();
    expect(observed).toHaveLength(1);
    expect(observed[0]).toMatchObject({ ready: true, barCount: 2 });

    h.controller.dispose();
  });

  test("빈 차트가 첫 확정 실시간 봉을 받아도 초기 범위 적용과 ready 전환 뒤에 뷰포트 구독자를 깨운다", async () => {
    const h = createHarness();
    h.controller.apply(h.view);
    h.normal.shift()!.resolve(pageOf("D", []));
    await flush();

    const readySnapshots: { barCount: number; range: { from: number; to: number } | null }[] = [];
    h.controller.subscribeViewport(() => {
      const snap = h.controller.viewportSnapshot();
      if (snap?.ready) readySnapshots.push({ barCount: snap.bars.length, range: fakeRange ? { ...fakeRange } : null });
    });

    h.emitLive({ type: "confirmed", sub: "sub-1", seq: 1, bar: dayBar("2026-11-10", 70_000) });
    await flush();

    expect(readySnapshots).toHaveLength(1);
    expect(readySnapshots[0]).toMatchObject({ barCount: 1 });
    expect(readySnapshots[0]?.range).not.toBeNull();

    h.controller.dispose();
  });
});
