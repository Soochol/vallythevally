// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { BarsQuery, JumpQuery } from "../api/bars";
import type { Bar } from "../api/generated/Bar";
import type { BarsPage } from "../api/generated/BarsPage";
import type { JumpBarsPage } from "../api/generated/JumpBarsPage";
import type { Period } from "../api/generated/Period";
import { shownVenue } from "../lib/venue";
import { installDomShims, resetDomAfterEach } from "../test/domSetup";
import { barInterval } from "./crosshairSync";
import { DEFAULT_CHART_SETTINGS, type ChartSettings } from "./settings";
import { readThemeTokens } from "./theme";
import { toChartTime } from "./time";

let fakeTimes: number[] = [];
let fakeRange: { from: number; to: number } | null = null;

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
        setVisibleLogicalRange: (range: { from: number; to: number }) => { fakeRange = range; },
        subscribeVisibleLogicalRangeChange: () => {},
        subscribeSizeChange: () => {},
        width: () => 600,
        height: () => 24,
        options: () => ({ barSpacing: 8, rightBarStaysOnScroll: true }),
        applyOptions: () => {},
        timeToCoordinate: (time: number) => {
          const idx = fakeTimes.indexOf(time);
          return idx >= 0 ? idx * 8 : null;
        },
        logicalToCoordinate: (index: number) => (index >= 0 && index < fakeTimes.length ? index : null),
        coordinateToTime: (coord: number) => (coord >= 0 && coord < fakeTimes.length ? fakeTimes[coord]! : null),
        timeToIndex: (time: number) => {
          const idx = fakeTimes.indexOf(time);
          return idx >= 0 ? idx : null;
        },
        scrollPosition: () => 0,
        scrollToPosition: () => {},
      };
      const makeSeries = () => ({
        setData: (data: readonly { time: number }[]) => { fakeTimes = data.map((d) => d.time); },
        update: (bar: { time: number }) => {
          if (fakeTimes.at(-1) === bar.time) return;
          fakeTimes.push(bar.time);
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
        addSeries: makeSeries,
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

import { type CellStatus, type CellView, ChartController } from "./ChartController";

const kst = (iso: string) => Date.parse(`${iso}+09:00`) / 1000;
const bar = (t: number, price = 70_000): Bar => ({ t, o: price, h: price + 100, l: price - 100, c: price, v: 100 });
const pageOf = (period: Period, bars: Bar[], nextBefore: number | null = null): BarsPage => ({
  symbol: "005930",
  venue: "combined",
  period,
  bars,
  current: null,
  nextBefore,
  seq: null,
});

interface Pending<Q, R> {
  q: Q;
  resolve: (value: R) => void;
  reject: (reason: unknown) => void;
}

function flush() {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

function createHarness() {
  const el = document.createElement("div");
  Object.defineProperty(el, "clientWidth", { value: 800, configurable: true });
  Object.defineProperty(el, "clientHeight", { value: 400, configurable: true });
  document.body.append(el);
  const statuses: CellStatus[] = [];
  const notices: string[] = [];
  const normal: Pending<BarsQuery, BarsPage>[] = [];
  const jumps: Pending<JumpQuery, JumpBarsPage>[] = [];
  const controller = new ChartController(el, {
    tokens: readThemeTokens(),
    onStatus: (status) => { statuses.push(status); },
    onNotice: (message) => { notices.push(message); },
    fetchPage: (q) => new Promise((resolve, reject) => { normal.push({ q, resolve, reject }); }),
    fetchJump: (q) => new Promise((resolve, reject) => { jumps.push({ q, resolve, reject }); }),
    indicators: () => ({ chart: 1, post: () => {}, close: () => {} }),
  });
  const view = (period: Period, overrides: Partial<CellView> = {}, settings: Partial<ChartSettings> = {}): CellView => ({
    symbol: "005930",
    venue: shownVenue("005930", "combined", undefined),
    period,
    settings: { ...DEFAULT_CHART_SETTINGS, visibleBars: 10, ...settings },
    info: undefined,
    keepDateOnPeriodChange: true,
    ...overrides,
  });
  return { el, controller, statuses, notices, normal, jumps, view };
}

beforeEach(() => {
  fakeTimes = [];
  fakeRange = null;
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

describe("ChartController 주기 전환 날짜 유지 회귀", () => {
  test("settleKeep 진행 중 jumpTo로 취소되어도 ready 상태를 반드시 방출한다", async () => {
    const h = createHarness();
    const daily = [
      bar(kst("2026-10-01T00:00:00")),
      bar(kst("2026-10-15T00:00:00")),
      bar(kst("2026-11-05T00:00:00")),
      bar(kst("2026-11-09T00:00:00")),
    ];
    h.controller.apply(h.view("D"));
    h.normal.shift()!.resolve(pageOf("D", daily));
    await flush();
    expect(h.statuses.at(-1)?.kind).toBe("ready");

    fakeRange = { from: 0, to: 0 };
    h.controller.apply(h.view("W"));
    const recentWeeks = [
      bar(kst("2026-11-02T00:00:00")),
      bar(kst("2026-11-09T00:00:00")),
    ];
    h.normal.shift()!.resolve(pageOf("W", recentWeeks, recentWeeks[0]!.t));
    await flush();

    expect(h.statuses.at(-1)).toEqual({ kind: "loading" });
    expect(h.normal).toHaveLength(1);
    expect(h.normal[0]!.q.before).toBe(recentWeeks[0]!.t);

    const outcome = await h.controller.jumpTo({
      date: "2026-11-08",
      interval: barInterval(kst("2026-11-02T00:00:00"), "W"),
    });
    expect(outcome).toBe("moved");
    expect(h.statuses.at(-1)?.kind).toBe("ready");
    h.controller.dispose();
  });

  test("일반 모드 settleKeep 중 endJumpMode 호출은 settleKeep을 취소하지 않고 ready로 완료한다", async () => {
    const h = createHarness();
    const daily = [
      bar(kst("2026-10-01T00:00:00")),
      bar(kst("2026-11-05T00:00:00")),
      bar(kst("2026-11-09T00:00:00")),
    ];
    h.controller.apply(h.view("D"));
    h.normal.shift()!.resolve(pageOf("D", daily));
    await flush();

    fakeRange = { from: 0, to: 0 };
    h.controller.apply(h.view("W"));
    const recentWeeks = [
      bar(kst("2026-11-02T00:00:00")),
      bar(kst("2026-11-09T00:00:00")),
    ];
    h.normal.shift()!.resolve(pageOf("W", recentWeeks, recentWeeks[0]!.t));
    await flush();
    expect(h.statuses.at(-1)).toEqual({ kind: "loading" });
    expect(h.normal).toHaveLength(1);

    h.controller.endJumpMode();

    h.normal.shift()!.resolve(pageOf("W", [bar(kst("2026-09-28T00:00:00"))], null));
    await flush();

    expect(h.statuses.at(-1)?.kind).toBe("ready");
    expect(fakeRange).not.toBeNull();
    expect(fakeTimes[Math.round(fakeRange!.to)]).toBe(toChartTime(kst("2026-09-28T00:00:00")));
    h.controller.dispose();
  });

  test("일반 모드에서 regularHoursOnly 필터 뒤 봉이 0개면 fallbackPendingKeep이 에러 상태를 방출한다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T13:00:00+09:00"));
    const h = createHarness();
    const bars5m = [
      bar(kst("2026-11-09T09:05:00")),
      bar(kst("2026-11-09T09:10:00")),
      bar(kst("2026-11-09T09:15:00")),
    ];
    h.controller.apply(h.view("5m", {}, { regularHoursOnly: true }));
    h.normal.shift()!.resolve(pageOf("5m", bars5m));
    await flush();
    expect(h.statuses.at(-1)?.kind).toBe("ready");

    fakeRange = { from: 0, to: 0 };
    h.controller.apply(h.view("1m", {}, { regularHoursOnly: true }));
    h.normal.shift()!.resolve(pageOf("1m", [bar(kst("2026-11-09T08:30:00"))], kst("2026-11-09T08:30:00")));
    await flush();
    expect(h.statuses.at(-1)).toEqual({ kind: "loading" });
    expect(h.normal).toHaveLength(1);

    h.normal.shift()!.resolve(pageOf("1m", [bar(kst("2026-11-09T08:20:00"))], null));
    await flush();

    expect(h.statuses.at(-1)?.kind).toBe("error");
    h.controller.dispose();
  });

  test("빠른 연속 주기 전환 D->W->M에서 중간 봉이 비어 있어도 최초 보던 날짜를 유지한다", async () => {
    const h = createHarness();
    const daily = [
      bar(kst("2026-08-14T00:00:00")),
      bar(kst("2026-09-14T00:00:00")),
      bar(kst("2026-10-14T00:00:00")),
      bar(kst("2026-11-09T00:00:00")),
    ];
    h.controller.apply(h.view("D"));
    h.normal.shift()!.resolve(pageOf("D", daily));
    await flush();

    fakeRange = { from: 0, to: 0 };
    h.controller.apply(h.view("W"));
    const pendingW = h.normal.shift()!;
    h.controller.apply(h.view("M"));
    const pendingM = h.normal.shift()!;

    const monthly = [
      bar(kst("2026-08-01T00:00:00")),
      bar(kst("2026-09-01T00:00:00")),
      bar(kst("2026-10-01T00:00:00")),
      bar(kst("2026-11-01T00:00:00")),
    ];
    pendingM.resolve(pageOf("M", monthly));
    pendingW.resolve(pageOf("W", [bar(kst("2026-11-09T00:00:00"))]));
    await flush();

    expect(h.statuses.at(-1)?.kind).toBe("ready");
    expect(fakeRange).not.toBeNull();
    expect(fakeTimes[Math.round(fakeRange!.to)]).toBe(toChartTime(kst("2026-08-01T00:00:00")));
    h.controller.dispose();
  });

  test("settleKeep 진행 중 다른 주기로 연달아 전환해도 최초 보던 과거 날짜를 유지한다", async () => {
    const h = createHarness();
    const daily = [
      bar(kst("2026-08-14T00:00:00")),
      bar(kst("2026-10-14T00:00:00")),
      bar(kst("2026-11-09T00:00:00")),
    ];
    h.controller.apply(h.view("D"));
    h.normal.shift()!.resolve(pageOf("D", daily));
    await flush();

    fakeRange = { from: 0, to: 0 };
    h.controller.apply(h.view("W"));
    const recentWeeks = [bar(kst("2026-11-02T00:00:00")), bar(kst("2026-11-09T00:00:00"))];
    h.normal.shift()!.resolve(pageOf("W", recentWeeks, recentWeeks[0]!.t));
    await flush();
    expect(h.statuses.at(-1)).toEqual({ kind: "loading" });

    h.controller.apply(h.view("M"));
    const monthly = [
      bar(kst("2026-08-01T00:00:00")),
      bar(kst("2026-09-01T00:00:00")),
      bar(kst("2026-10-01T00:00:00")),
      bar(kst("2026-11-01T00:00:00")),
    ];
    h.normal.at(-1)!.resolve(pageOf("M", monthly));
    await flush();

    expect(h.statuses.at(-1)?.kind).toBe("ready");
    expect(fakeRange).not.toBeNull();
    expect(fakeTimes[Math.round(fakeRange!.to)]).toBe(toChartTime(kst("2026-08-01T00:00:00")));
    h.controller.dispose();
  });
});
