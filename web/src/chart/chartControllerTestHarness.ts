import { afterEach, beforeEach, vi } from "vitest";
import type { DeepPartial, ChartOptions, IPanePrimitive, Time } from "lightweight-charts";
import type { BarsQuery, JumpQuery } from "../api/bars";
import type { Bar } from "../api/generated/Bar";
import type { BarsPage } from "../api/generated/BarsPage";
import type { JumpBarsPage } from "../api/generated/JumpBarsPage";
import type { Period } from "../api/generated/Period";
import type { MarketSocketLike, SubEvent } from "../feed/marketSocket";
import { shownVenue } from "../lib/venue";
import { installDomShims, resetDomAfterEach } from "../test/domSetup";
import type { CellStatus, CellView, ChartController, ControllerDeps } from "./ChartController";
import type { ToWorker } from "./indicators/protocol";
import type { JumpBadgeState } from "./jumpBadge";
import { SAVED_CHART_BASE_SETTINGS, type ChartSettings } from "./settings";
import { readThemeTokens } from "./theme";

export interface MockLogicalRange {
  from: number;
  to: number;
}

export interface PendingRequest<Q, R> {
  q: Q;
  resolve: (value: R) => void;
  reject: (reason: unknown) => void;
}

export const mockChartState = {
  times: [] as number[],
  range: null as MockLogicalRange | null,
  rangeListeners: [] as (() => void)[],
  chartElement: null as HTMLElement | null,
  mainSetDataCount: 0,
  mainUpdateCount: 0,
  panePrimitives: [] as IPanePrimitive<Time>[],
  vertGridColor: undefined as string | undefined,
  reset() {
    this.times = [];
    this.range = null;
    this.rangeListeners = [];
    this.chartElement = null;
    this.mainSetDataCount = 0;
    this.mainUpdateCount = 0;
    this.panePrimitives = [];
    this.vertGridColor = undefined;
  },
};

export function createMockLightweightCharts(actual: typeof import("lightweight-charts")) {
  return {
    ...actual,
    createChart: (el: HTMLElement, initialOptions?: DeepPartial<ChartOptions>) => {
      if (typeof initialOptions?.grid?.vertLines?.color === "string") {
        mockChartState.vertGridColor = initialOptions.grid.vertLines.color;
      }
      const chartEl = document.createElement("div");
      el.append(chartEl);
      mockChartState.chartElement = chartEl;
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
        attachPrimitive: (primitive: IPanePrimitive<Time>) => {
          mockChartState.panePrimitives.push(primitive);
        },
        detachPrimitive: () => {},
        getHeight: () => 400,
        getHTMLElement: () => el,
        priceScale: () => priceScale,
      };
      const timeScale = {
        getVisibleLogicalRange: () => mockChartState.range,
        setVisibleLogicalRange: (range: MockLogicalRange) => {
          mockChartState.range = range;
          for (const listener of mockChartState.rangeListeners) listener();
        },
        subscribeVisibleLogicalRangeChange: (cb: () => void) => {
          mockChartState.rangeListeners.push(cb);
        },
        subscribeSizeChange: () => {},
        width: () => 600,
        height: () => 24,
        options: () => ({ barSpacing: 8, rightBarStaysOnScroll: true }),
        applyOptions: () => {},
        timeToCoordinate: (time: number) => {
          const idx = mockChartState.times.indexOf(time);
          return idx >= 0 ? idx * 8 : null;
        },
        logicalToCoordinate: (index: number) => (index >= 0 && index < mockChartState.times.length ? index : null),
        coordinateToLogical: (coord: number) => coord,
        coordinateToTime: (coord: number) => (coord >= 0 && coord < mockChartState.times.length ? mockChartState.times[coord]! : null),
        timeToIndex: (time: number) => {
          const idx = mockChartState.times.indexOf(time);
          return idx >= 0 ? idx : null;
        },
        scrollPosition: () => 0,
        scrollToPosition: () => {},
      };
      const makeSeries = (isMain: boolean) => ({
        setData: (data: readonly { time: number }[]) => {
          if (isMain) {
            mockChartState.mainSetDataCount += 1;
            mockChartState.times = data.map((d) => d.time);
            if (data.length === 0) mockChartState.range = null;
          }
        },
        update: (bar: { time: number }) => {
          if (isMain) {
            mockChartState.mainUpdateCount += 1;
            if (mockChartState.times.at(-1) === bar.time) return;
            mockChartState.times.push(bar.time);
          }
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
        attachPrimitive: (primitive: IPanePrimitive<Time>) => {
          mockChartState.panePrimitives.push(primitive);
        },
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
        batchData: (change: () => void) => change(),
        applyOptions: (next: Partial<typeof chartOptions> & DeepPartial<ChartOptions>) => {
          chartOptions = { ...chartOptions, ...next };
          if (typeof next.grid?.vertLines?.color === "string") {
            mockChartState.vertGridColor = next.grid.vertLines.color;
          }
        },
        options: () => chartOptions,
        priceScale: () => priceScale,
        timeScale: () => timeScale,
        subscribeCrosshairMove: () => {},
        takeScreenshot: () => document.createElement("canvas"),
        remove: () => { chartEl.remove(); },
      };
    },
  };
}

export const kst = (iso: string) => Date.parse(`${iso}+09:00`) / 1000;

export const dayBar = (date: string, price = 70_000): Bar => ({
  t: kst(`${date}T00:00:00`),
  o: price,
  h: price + 500,
  l: price - 500,
  c: price,
  v: 1000,
});

export const minBar = (iso: string, price = 70_000): Bar => ({
  t: kst(iso),
  o: price,
  h: price + 100,
  l: price - 100,
  c: price,
  v: 100,
});

export const pageOf = (
  period: Period,
  bars: Bar[],
  nextBefore: number | null = null,
  current: Bar | null = null,
  symbol = "005930",
): BarsPage => ({
  symbol,
  venue: "combined",
  period,
  bars,
  current,
  nextBefore,
  seq: null,
});

export const jumpPageOf = (
  period: Period,
  date: string,
  bars: Bar[],
  nextBefore: number | null = null,
): JumpBarsPage => ({
  symbol: "005930",
  venue: "combined",
  period,
  date,
  bars,
  nextBefore,
  unadjustedDays: [],
});

export function flush() {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

export function createChartControllerHarness(ControllerClass: typeof ChartController, deps: Partial<ControllerDeps> = {}) {
  const el = document.createElement("div");
  Object.defineProperty(el, "clientWidth", { value: 800, configurable: true });
  Object.defineProperty(el, "clientHeight", { value: 400, configurable: true });
  document.body.append(el);

  const statuses: CellStatus[] = [];
  const notices: string[] = [];
  const badges: (JumpBadgeState | null)[] = [];
  const workerMessages: ToWorker[] = [];
  const normal: PendingRequest<BarsQuery, BarsPage>[] = [];
  const jumps: PendingRequest<JumpQuery, JumpBarsPage>[] = [];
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

  const controller = new ControllerClass(el, {
    tokens: readThemeTokens(),
    onStatus: (status) => { statuses.push(status); },
    onNotice: (message) => { notices.push(message); },
    onJumpBadge: (state) => { badges.push(state); },
    fetchPage: (q) => new Promise((resolve, reject) => { normal.push({ q, resolve, reject }); }),
    fetchJump: (q) => new Promise((resolve, reject) => { jumps.push({ q, resolve, reject }); }),
    socket,
    indicators: () => ({
      chart: 1,
      post: (msg) => { workerMessages.push(msg); },
      close: () => {},
    }),
    ...deps,
  });

  const view = (period: Period, overrides: Partial<CellView> = {}, settings: Partial<ChartSettings> = {}): CellView => ({
    symbol: "005930",
    venue: shownVenue("005930", "combined", undefined),
    period,
    settings: { ...SAVED_CHART_BASE_SETTINGS, visibleBars: 10, ...settings },
    info: undefined,
    keepDateOnPeriodChange: true,
    ...overrides,
  });

  const emitLive = (event: SubEvent) => {
    for (const listener of subListeners) listener(event);
  };

  return { el, controller, statuses, notices, badges, workerMessages, normal, jumps, view, emitLive };
}

export function setupChartControllerDomTest() {
  beforeEach(() => {
    mockChartState.reset();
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
}
