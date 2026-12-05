// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { BarsQuery, JumpQuery } from "../api/bars";
import { ApiRequestError } from "../api/http";
import type { Bar } from "../api/generated/Bar";
import type { BarsPage } from "../api/generated/BarsPage";
import type { JumpBarsPage } from "../api/generated/JumpBarsPage";
import type { Period } from "../api/generated/Period";
import type { CellStatus } from "./ChartController";
import { shownVenue } from "../lib/venue";
import { installDomShims, resetDomAfterEach } from "../test/domSetup";
import { DEFAULT_CHART_SETTINGS } from "./settings";
import { readThemeTokens } from "./theme";

interface CrosshairMoveArg {
  time?: number;
  point?: { x: number; y: number };
  sourceEvent?: unknown;
}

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
        applyOptions: (next: Partial<typeof chartOptions>) => { chartOptions = { ...chartOptions, ...next }; },
        options: () => chartOptions,
        priceScale: () => priceScale,
        timeScale: () => timeScale,
        subscribeCrosshairMove: (_cb: (param: CrosshairMoveArg) => void) => {},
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

describe("ChartController 새로 받기 실패", () => {
  function open() {
    const el = document.createElement("div");
    Object.defineProperty(el, "clientWidth", { value: 800, configurable: true });
    Object.defineProperty(el, "clientHeight", { value: 400, configurable: true });
    document.body.append(el);
    const fetches: { q: BarsQuery; resolve: (value: BarsPage) => void; reject: (error: ApiRequestError) => void }[] = [];
    const statuses: CellStatus[] = [];
    const controller = new ChartController(el, {
      tokens: readThemeTokens(),
      onStatus: (status) => statuses.push(status),
      fetchPage: (q) => new Promise((resolve, reject) => { fetches.push({ q, resolve, reject }); }),
      fetchJump: (_q: JumpQuery) => new Promise<JumpBarsPage>(() => {}),
      indicators: () => ({ chart: 1, post: () => {}, close: () => {} }),
    });
    const view: CellView = {
      symbol: "005930",
      venue: shownVenue("005930", "combined", undefined),
      period: "D",
      settings: { ...DEFAULT_CHART_SETTINGS, visibleBars: 10 },
      info: undefined,
      keepDateOnPeriodChange: false,
    };
    controller.apply(view);
    return { controller, fetches, statuses };
  }

  const maintenance = () => new ApiRequestError("kiwoom_unavailable", "점검", { reason: "kiwoom_error", retryAt: 1_000 });
  const t0 = kst("2026-11-23T00:00:00");

  test("처음 받기가 실패하면 칸 오류로 알린다", async () => {
    const { controller, fetches, statuses } = open();
    fetches.shift()!.reject(maintenance());
    await flush();
    expect(statuses.at(-1)).toMatchObject({ kind: "error" });
    controller.dispose();
  });

  test("받아 둔 봉이 있으면 다시 받기가 실패해도 봉을 지우지 않고 경고를 붙인다", async () => {
    const { controller, fetches, statuses } = open();
    fetches.shift()!.resolve(pageOf("D", [bar(t0), bar(t0 + 86_400, 71_000)]));
    await flush();
    expect(statuses.at(-1)).toMatchObject({ kind: "ready", latest: { t: t0 + 86_400 } });

    controller.reload();
    expect(statuses.at(-1)).toEqual({ kind: "loading" });
    fetches.shift()!.reject(maintenance());
    await flush();
    const status = statuses.at(-1);
    expect(status).toMatchObject({ kind: "ready", latest: { t: t0 + 86_400 }, prev: { t: t0 }, isCurrent: false });
    expect(status).toMatchObject({ refreshError: { code: "kiwoom_unavailable" } });

    controller.reload();
    fetches.shift()!.resolve(pageOf("D", [bar(t0), bar(t0 + 86_400, 72_000)]));
    await flush();
    const recovered = statuses.at(-1);
    expect(recovered).toMatchObject({ kind: "ready", latest: { c: 72_000 } });
    expect(recovered).not.toMatchObject({ refreshError: { code: expect.anything() } });
    controller.dispose();
  });

  test("종목이 없다는 응답은 받아 둔 봉이 있어도 칸 오류로 바꾼다", async () => {
    const { controller, fetches, statuses } = open();
    fetches.shift()!.resolve(pageOf("D", [bar(t0)]));
    await flush();
    controller.reload();
    fetches.shift()!.reject(new ApiRequestError("unknown_symbol", "없음"));
    await flush();
    expect(statuses.at(-1)).toMatchObject({ kind: "error" });
    controller.dispose();
  });
});
