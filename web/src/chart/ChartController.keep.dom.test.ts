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
import { periodKeepCappedNotice, periodKeepNotice } from "./barJump";
import { SAVED_CHART_BASE_SETTINGS, type ChartSettings } from "./settings";
import { readThemeTokens } from "./theme";
import { toChartTime } from "../lib/time";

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
        setVisibleLogicalRange: (range: { from: number; to: number }) => { fakeRange = range; },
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
        addCustomSeries: makeSeries,
        removeSeries: () => {},
        batchData: (change: () => void) => change(),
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
const jumpPage = (period: Period, date: string, bars: Bar[], nextBefore: number | null = null): JumpBarsPage => ({
  symbol: "005930",
  venue: "combined",
  period,
  date,
  bars,
  nextBefore,
  unadjustedDays: [],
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
    settings: { ...SAVED_CHART_BASE_SETTINGS, visibleBars: 10, ...settings },
    info: undefined,
    keepDateOnPeriodChange: true,
    ...overrides,
  });
  return { el, controller, statuses, notices, normal, jumps, view };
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

  test("실시간 분봉 liveExtend settleKeep 진행 중 regularHoursOnly를 전환해도 실시간을 유지하며 기준 구간에 맞춘다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    h.controller.apply(h.view("5m"));
    h.normal.shift()!.resolve(pageOf("5m", [
      bar(kst("2026-11-06T14:00:00")),
      bar(kst("2026-11-09T14:55:00")),
    ]));
    await flush();

    fakeRange = { from: 0, to: 0 };
    h.controller.apply(h.view("1m"));
    const firstToday1m = kst("2026-11-09T09:00:00");
    const latest1m = kst("2026-11-09T14:59:00");
    h.normal.shift()!.resolve(pageOf("1m", [bar(firstToday1m), bar(latest1m)], firstToday1m));
    await flush();
    expect(h.jumps).toHaveLength(0);
    expect(h.normal).toHaveLength(1);
    expect(h.normal[0]!.q).toMatchObject({ period: "1m", before: firstToday1m });

    h.normal.length = 0;
    h.controller.apply(h.view("1m", {}, { regularHoursOnly: true }));
    expect(h.jumps).toHaveLength(0);
    expect(h.normal).toHaveLength(1);
    expect(h.normal[0]!.q).toMatchObject({ period: "1m", regularHours: true });
    expect(h.normal[0]!.q.before).toBeUndefined();

    h.normal.shift()!.resolve(pageOf("1m", [bar(firstToday1m), bar(latest1m)], firstToday1m));
    await flush();
    expect(h.jumps).toHaveLength(0);
    expect(h.normal).toHaveLength(1);
    expect(h.normal[0]!.q).toMatchObject({ period: "1m", regularHours: true, before: firstToday1m });

    h.normal.shift()!.resolve(pageOf("1m", [
      bar(kst("2026-11-06T14:00:00")),
      bar(kst("2026-11-06T14:04:00")),
    ], null));
    await flush();

    expect(h.jumps).toHaveLength(0);
    expect(h.controller.jumpBadgeState()).toBeNull();
    expect(h.statuses.at(-1)?.kind).toBe("ready");
    expect(fakeRange).not.toBeNull();
    expect(fakeTimes[Math.round(fakeRange!.to)]).toBe(toChartTime(kst("2026-11-06T14:04:00")));

    h.controller.apply(h.view("1m", {}, { regularHoursOnly: false }));
    expect(h.normal).toHaveLength(1);
    expect(h.normal[0]!.q).toMatchObject({ period: "1m" });
    expect(h.normal[0]!.q.regularHours).toBeUndefined();
    const afterSettle = [
      bar(kst("2026-11-06T14:04:00")),
      bar(firstToday1m),
      bar(latest1m),
    ];
    h.normal.shift()!.resolve(pageOf("1m", afterSettle, null));
    await flush();
    expect(h.statuses.at(-1)?.kind).toBe("ready");
    expect(fakeRange!.to).toBeGreaterThanOrEqual(afterSettle.length - 1);
    h.controller.dispose();
  });

  test("실시간 분봉 첫 응답 대기 중 regularHoursOnly를 전환해도 liveExtend 기준 구간을 유지한다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    h.controller.apply(h.view("5m"));
    h.normal.shift()!.resolve(pageOf("5m", [
      bar(kst("2026-11-06T14:00:00")),
      bar(kst("2026-11-09T14:55:00")),
    ]));
    await flush();

    fakeRange = { from: 0, to: 0 };
    h.controller.apply(h.view("1m"));
    h.normal.length = 0;

    h.controller.apply(h.view("1m", {}, { regularHoursOnly: true }));
    expect(h.jumps).toHaveLength(0);
    expect(h.normal).toHaveLength(1);
    expect(h.normal[0]!.q).toMatchObject({ period: "1m", regularHours: true });
    h.normal.shift()!.resolve(pageOf("1m", [
      bar(kst("2026-11-06T14:04:00")),
      bar(kst("2026-11-09T14:59:00")),
    ], null));
    await flush();

    expect(h.jumps).toHaveLength(0);
    expect(h.controller.jumpBadgeState()).toBeNull();
    expect(h.statuses.at(-1)?.kind).toBe("ready");
    expect(fakeTimes[Math.round(fakeRange!.to)]).toBe(toChartTime(kst("2026-11-06T14:04:00")));
    h.controller.dispose();
  });

  test("주봉 settleKeep 진행 중 regularHoursOnly를 전환해도 재조회 뒤 기준 구간에 맞춘다", async () => {
    const h = createHarness();
    h.controller.apply(h.view("D"));
    h.normal.shift()!.resolve(pageOf("D", [
      bar(kst("2026-10-01T00:00:00")),
      bar(kst("2026-11-05T00:00:00")),
      bar(kst("2026-11-09T00:00:00")),
    ]));
    await flush();

    fakeRange = { from: 0, to: 0 };
    h.controller.apply(h.view("W"));
    const recentWeeks = [
      bar(kst("2026-11-02T00:00:00")),
      bar(kst("2026-11-09T00:00:00")),
    ];
    h.normal.shift()!.resolve(pageOf("W", recentWeeks, recentWeeks[0]!.t));
    await flush();
    expect(h.normal).toHaveLength(1);

    h.normal.length = 0;
    h.controller.apply(h.view("W", {}, { regularHoursOnly: true }));
    expect(h.normal).toHaveLength(1);
    expect(h.normal[0]!.q).toMatchObject({ period: "W", regularHours: true });
    h.normal.shift()!.resolve(pageOf("W", recentWeeks, recentWeeks[0]!.t));
    await flush();

    expect(h.normal).toHaveLength(1);
    expect(h.normal[0]!.q).toMatchObject({ period: "W", regularHours: true, before: recentWeeks[0]!.t });
    h.normal.shift()!.resolve(pageOf("W", [bar(kst("2026-09-28T00:00:00"))], null));
    await flush();

    expect(h.statuses.at(-1)?.kind).toBe("ready");
    expect(fakeRange).not.toBeNull();
    expect(fakeTimes[Math.round(fakeRange!.to)]).toBe(toChartTime(kst("2026-09-28T00:00:00")));
    h.controller.dispose();
  });

  test("바로가기 모드에서 주봉으로 전환해 settleKeep 진행 중 regularHoursOnly를 전환해도 기준 구간을 유지한다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    h.controller.apply(h.view("5m"));
    h.normal.shift()!.resolve(pageOf("5m", [bar(kst("2026-11-09T14:55:00"))]));
    await flush();

    const entered = h.controller.jumpToDate("2026-10-01");
    h.jumps.shift()!.resolve({
      symbol: "005930",
      venue: "combined",
      period: "5m",
      date: "2026-10-01",
      bars: [bar(kst("2026-10-01T15:25:00"))],
      nextBefore: null,
      unadjustedDays: [],
    });
    expect(await entered).toBe("moved");

    h.controller.apply(h.view("W"));
    const recentWeeks = [
      bar(kst("2026-11-02T00:00:00")),
      bar(kst("2026-11-09T00:00:00")),
    ];
    h.normal.shift()!.resolve(pageOf("W", recentWeeks, recentWeeks[0]!.t));
    await flush();
    expect(h.normal).toHaveLength(1);

    h.normal.length = 0;
    h.controller.apply(h.view("W", {}, { regularHoursOnly: true }));
    expect(h.normal).toHaveLength(1);
    expect(h.normal[0]!.q).toMatchObject({ period: "W", regularHours: true });
    h.normal.shift()!.resolve(pageOf("W", recentWeeks, recentWeeks[0]!.t));
    await flush();

    expect(h.normal).toHaveLength(1);
    expect(h.normal[0]!.q).toMatchObject({ period: "W", regularHours: true, before: recentWeeks[0]!.t });
    h.normal.shift()!.resolve(pageOf("W", [bar(kst("2026-09-28T00:00:00"))], null));
    await flush();

    expect(h.statuses.at(-1)?.kind).toBe("ready");
    expect(fakeRange).not.toBeNull();
    expect(fakeTimes[Math.round(fakeRange!.to)]).toBe(toChartTime(kst("2026-09-28T00:00:00")));
    h.controller.dispose();
  });

  test("바로가기 모드에서 regularHoursOnly를 전환하면 기존 기준일 모드와 구간을 유지한다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    h.controller.apply(h.view("5m"));
    h.normal.shift()!.resolve(pageOf("5m", [bar(kst("2026-11-09T14:55:00"))]));
    await flush();

    const entered = h.controller.jumpTo({
      date: "2026-11-05",
      interval: barInterval(kst("2026-11-05T14:00:00"), "5m"),
    });
    const pastBars = [bar(kst("2026-11-05T14:00:00")), bar(kst("2026-11-05T15:25:00"))];
    h.jumps.shift()!.resolve({
      symbol: "005930",
      venue: "combined",
      period: "5m",
      date: "2026-11-05",
      bars: pastBars,
      nextBefore: null,
      unadjustedDays: [],
    });
    expect(await entered).toBe("moved");

    h.controller.apply(h.view("5m", {}, { regularHoursOnly: true }));
    expect(h.normal).toHaveLength(0);
    expect(h.jumps).toHaveLength(1);
    expect(h.jumps[0]!.q).toMatchObject({ period: "5m", date: "2026-11-05", regularHours: true });
    h.jumps.shift()!.resolve({
      symbol: "005930",
      venue: "combined",
      period: "5m",
      date: "2026-11-05",
      bars: pastBars,
      nextBefore: null,
      unadjustedDays: [],
    });
    await flush();

    expect(h.statuses.at(-1)?.kind).toBe("ready");
    expect(h.controller.jumpBadgeState()?.date).toBe("2026-11-05");
    expect(fakeTimes[Math.round(fakeRange!.to)]).toBe(toChartTime(kst("2026-11-05T14:00:00")));
    h.controller.dispose();
  });

  test("바로가기 모드에서 거래소만 바뀌면 새 거래소의 같은 날짜와 구간을 유지한다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    const krx = { venue: shownVenue("005930", "krx", undefined) };
    h.controller.apply(h.view("5m", krx));
    h.normal.shift()!.resolve(pageOf("5m", [bar(kst("2026-11-09T14:55:00"))]));
    await flush();

    const entered = h.controller.jumpTo({
      date: "2026-11-05",
      interval: barInterval(kst("2026-11-05T14:00:00"), "5m"),
    });
    const pastBars = [bar(kst("2026-11-05T14:00:00")), bar(kst("2026-11-05T15:25:00"))];
    h.jumps.shift()!.resolve(jumpPage("5m", "2026-11-05", pastBars));
    expect(await entered).toBe("moved");

    h.controller.apply(h.view("5m"));
    expect(h.normal).toHaveLength(0);
    expect(h.jumps).toHaveLength(1);
    expect(h.jumps[0]!.q).toMatchObject({ period: "5m", date: "2026-11-05", venue: "combined" });
    h.jumps.shift()!.resolve(jumpPage("5m", "2026-11-05", pastBars));
    await flush();

    expect(h.statuses.at(-1)?.kind).toBe("ready");
    expect(h.controller.jumpBadgeState()?.date).toBe("2026-11-05");
    expect(fakeTimes[Math.round(fakeRange!.to)]).toBe(toChartTime(kst("2026-11-05T14:00:00")));
    h.controller.dispose();
  });

  test("실시간 분봉에서 지난 봉을 보던 중 거래소만 바뀌면 보던 구간을 유지한다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    const bars = Array.from({ length: 30 }, (_, i) => bar(kst("2026-11-09T10:00:00") + i * 300));
    h.controller.apply(h.view("5m", { venue: shownVenue("005930", "krx", undefined) }));
    h.normal.shift()!.resolve(pageOf("5m", bars));
    await flush();
    fakeRange = { from: 2, to: 12 };

    h.controller.apply(h.view("5m"));
    expect(h.normal).toHaveLength(1);
    expect(h.normal[0]!.q).toMatchObject({ period: "5m", venue: "combined" });
    h.normal.shift()!.resolve(pageOf("5m", bars));
    await flush();

    expect(h.statuses.at(-1)?.kind).toBe("ready");
    expect(h.controller.jumpBadgeState()).toBeNull();
    expect(fakeTimes[Math.round(fakeRange!.to)]).toBe(toChartTime(bars[12]!.t));
    h.controller.dispose();
  });

  async function startRegularToggleAfterSettledJump() {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    h.controller.apply(h.view("1m"));
    h.normal.shift()!.resolve(pageOf("1m", [bar(kst("2026-11-09T14:59:00"))]));
    await flush();

    const entered = h.controller.jumpTo({
      date: "2026-11-05",
      interval: barInterval(kst("2026-11-05T09:30:00"), "5m"),
    });
    h.jumps.shift()!.resolve(jumpPage("1m", "2026-11-05", [
      bar(kst("2026-11-05T09:30:00")),
      bar(kst("2026-11-05T09:34:00")),
      bar(kst("2026-11-05T15:40:00")),
    ], null));
    expect(await entered).toBe("moved");
    expect(h.statuses.at(-1)?.kind).toBe("ready");

    h.controller.apply(h.view("1m", {}, { regularHoursOnly: true }));
    expect(h.normal).toHaveLength(0);
    expect(h.jumps).toHaveLength(1);
    expect(h.jumps[0]!.q).toMatchObject({ period: "1m", date: "2026-11-05", regularHours: true });
    expect(h.jumps[0]!.q.before).toBeUndefined();

    const afterHoursT = kst("2026-11-05T15:40:00");
    h.jumps.shift()!.resolve(jumpPage("1m", "2026-11-05", [bar(afterHoursT)], afterHoursT));
    await flush();
    expect(h.statuses.at(-1)?.kind).toBe("loading");
    expect(h.jumps).toHaveLength(1);
    expect(h.jumps[0]!.q).toMatchObject({ period: "1m", date: "2026-11-05", regularHours: true, before: afterHoursT });
    return { h, afternoonT: kst("2026-11-05T14:00:00"), afternoonLastT: kst("2026-11-05T14:01:00") };
  }

  test("정착 완료된 바로가기 모드에서 regularHoursOnly 전환 뒤 첫 페이지가 필터로 비고 둘째 페이지에 목표 구간 이전 봉이 없으면 이어 받은 뒤 목표 구간에 맞춰 ready를 낸다", async () => {
    const { h, afternoonT, afternoonLastT } = await startRegularToggleAfterSettledJump();

    h.jumps.shift()!.resolve(jumpPage("1m", "2026-11-05", [bar(afternoonT), bar(afternoonLastT)], afternoonT));
    await flush();
    expect(h.statuses.at(-1)?.kind).toBe("loading");
    expect(h.controller.jumpBadgeState()).toMatchObject({ date: "2026-11-05", receiving: true });
    expect(h.jumps).toHaveLength(1);
    expect(h.jumps[0]!.q).toMatchObject({ period: "1m", date: "2026-11-05", regularHours: true, before: afternoonT });

    h.jumps.shift()!.resolve(jumpPage("1m", "2026-11-05", [bar(kst("2026-11-05T09:30:00")), bar(kst("2026-11-05T09:34:00"))], null));
    await flush();

    expect(h.statuses.at(-1)?.kind).toBe("ready");
    expect(h.controller.jumpBadgeState()).toMatchObject({ date: "2026-11-05", receiving: false });
    expect(fakeRange).not.toBeNull();
    expect(fakeTimes[Math.round(fakeRange!.to)]).toBe(toChartTime(kst("2026-11-05T09:34:00")));
    h.controller.dispose();
  });

  test("정착 완료된 바로가기 모드에서 regularHoursOnly 전환 뒤 첫 페이지가 필터로 비고 둘째 페이지가 nextBefore null이면 최신 봉으로 즉시 ready를 낸다", async () => {
    const { h, afternoonT, afternoonLastT } = await startRegularToggleAfterSettledJump();

    h.jumps.shift()!.resolve(jumpPage("1m", "2026-11-05", [bar(afternoonT), bar(afternoonLastT)], null));
    await flush();

    expect(h.jumps).toHaveLength(0);
    expect(h.statuses.at(-1)?.kind).toBe("ready");
    expect(h.controller.jumpBadgeState()).toMatchObject({ date: "2026-11-05", receiving: false });
    expect(fakeRange).not.toBeNull();
    expect(fakeTimes[Math.min(fakeTimes.length - 1, Math.round(fakeRange!.to))]).toBe(toChartTime(afternoonLastT));
    h.controller.dispose();
  });

  test("정착 완료된 바로가기 모드에서 regularHoursOnly 전환 뒤 이어 받기 중 과거 페이지가 실패하면 받은 봉 최신 위치로 ready를 낸다", async () => {
    const { h, afternoonT, afternoonLastT } = await startRegularToggleAfterSettledJump();

    h.jumps.shift()!.resolve(jumpPage("1m", "2026-11-05", [bar(afternoonT), bar(afternoonLastT)], afternoonT));
    await flush();
    expect(h.statuses.at(-1)?.kind).toBe("loading");
    expect(h.jumps).toHaveLength(1);

    h.jumps.shift()!.reject(new Error("network"));
    await flush();

    expect(h.statuses.at(-1)?.kind).toBe("ready");
    expect(h.controller.jumpBadgeState()).toMatchObject({ date: "2026-11-05", receiving: false });
    expect(fakeRange).not.toBeNull();
    expect(fakeTimes[Math.min(fakeTimes.length - 1, Math.round(fakeRange!.to))]).toBe(toChartTime(afternoonLastT));
    h.controller.dispose();
  });

  async function startRegularToggleDuringJumpSettle() {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    h.controller.apply(h.view("5m"));
    h.normal.shift()!.resolve(pageOf("5m", [bar(kst("2026-11-09T14:55:00"))]));
    await flush();

    const entering = h.controller.jumpTo({
      date: "2026-11-05",
      interval: barInterval(kst("2026-11-05T09:30:00"), "5m"),
      forceMode: true,
    });
    h.jumps.length = 0;

    h.controller.apply(h.view("1m"));
    expect(await entering).toBe("cancelled");
    expect(h.jumps).toHaveLength(1);
    expect(h.jumps[0]!.q).toMatchObject({ period: "1m", date: "2026-11-05" });

    const afternoonT = kst("2026-11-05T14:00:00");
    h.jumps.shift()!.resolve(jumpPage("1m", "2026-11-05", [bar(afternoonT), bar(kst("2026-11-05T15:29:00"))], afternoonT));
    await flush();
    expect(h.statuses.at(-1)?.kind).toBe("loading");
    expect(h.jumps).toHaveLength(1);
    expect(h.jumps[0]!.q).toMatchObject({ period: "1m", date: "2026-11-05", before: afternoonT });

    h.jumps.length = 0;
    h.controller.apply(h.view("1m", {}, { regularHoursOnly: true }));
    expect(h.normal).toHaveLength(0);
    expect(h.jumps).toHaveLength(1);
    expect(h.jumps[0]!.q).toMatchObject({ period: "1m", date: "2026-11-05", regularHours: true });
    expect(h.jumps[0]!.q.before).toBeUndefined();

    const afterHoursT = kst("2026-11-05T15:40:00");
    h.jumps.shift()!.resolve(jumpPage("1m", "2026-11-05", [bar(afterHoursT)], afterHoursT));
    await flush();
    expect(h.statuses.at(-1)?.kind).toBe("loading");
    expect(h.jumps).toHaveLength(1);
    expect(h.jumps[0]!.q).toMatchObject({ period: "1m", date: "2026-11-05", regularHours: true, before: afterHoursT });
    return { h, afternoonT };
  }

  test("바로가기 모드 settleKeep 진행 중 regularHoursOnly를 전환해 첫 페이지가 필터로 비어도 목표 구간까지 이어 받은 뒤 ready를 낸다", async () => {
    const { h, afternoonT } = await startRegularToggleDuringJumpSettle();

    h.jumps.shift()!.resolve(jumpPage("1m", "2026-11-05", [bar(afternoonT), bar(kst("2026-11-05T14:01:00"))], afternoonT));
    await flush();
    expect(h.statuses.at(-1)?.kind).toBe("loading");
    expect(h.jumps).toHaveLength(1);
    expect(h.jumps[0]!.q).toMatchObject({ period: "1m", date: "2026-11-05", regularHours: true, before: afternoonT });

    h.jumps.shift()!.resolve(jumpPage("1m", "2026-11-05", [bar(kst("2026-11-05T09:30:00")), bar(kst("2026-11-05T09:34:00"))], null));
    await flush();

    expect(h.statuses.at(-1)?.kind).toBe("ready");
    expect(h.controller.jumpBadgeState()?.date).toBe("2026-11-05");
    expect(fakeRange).not.toBeNull();
    expect(fakeTimes[Math.round(fakeRange!.to)]).toBe(toChartTime(kst("2026-11-05T09:34:00")));
    expect(h.notices).toEqual([]);
    h.controller.dispose();
  });

  test("바로가기 모드 settleKeep 진행 중 regularHoursOnly를 전환했을 때 목표 구간이 없으면 periodKeepNotice를 내고 실시간으로 돌아간다", async () => {
    const { h, afternoonT } = await startRegularToggleDuringJumpSettle();

    h.jumps.shift()!.resolve(jumpPage("1m", "2026-11-05", [bar(afternoonT)], null));
    await flush();

    expect(h.notices).toEqual([periodKeepNotice("empty", "2026-11-05", "1m")]);
    expect(h.normal).toHaveLength(1);
    expect(h.normal[0]!.q).toMatchObject({ period: "1m", regularHours: true });
    h.normal.shift()!.resolve(pageOf("1m", [bar(kst("2026-11-09T14:59:00"))], null));
    await flush();

    expect(h.statuses.at(-1)?.kind).toBe("ready");
    expect(h.controller.jumpBadgeState()).toBeNull();
    h.controller.dispose();
  });

  test("바로가기 모드 settleKeep 진행 중 regularHoursOnly를 전환했을 때 목표 구간 직전 봉만 있으면 periodKeepNotice를 내고 그 봉에 맞춘다", async () => {
    const { h, afternoonT } = await startRegularToggleDuringJumpSettle();

    h.jumps.shift()!.resolve(jumpPage("1m", "2026-11-05", [bar(afternoonT)], afternoonT));
    await flush();
    expect(h.statuses.at(-1)?.kind).toBe("loading");
    expect(h.jumps).toHaveLength(1);

    h.jumps.shift()!.resolve(jumpPage("1m", "2026-11-05", [bar(kst("2026-11-05T09:10:00"))], null));
    await flush();

    expect(h.notices).toEqual([periodKeepNotice("previous", "2026-11-05", "1m")]);
    expect(h.statuses.at(-1)?.kind).toBe("ready");
    expect(h.controller.jumpBadgeState()?.date).toBe("2026-11-05");
    expect(fakeRange).not.toBeNull();
    expect(fakeTimes[Math.round(fakeRange!.to)]).toBe(toChartTime(kst("2026-11-05T09:10:00")));
    h.controller.dispose();
  });

  async function startRegularToggleDuringJumpEnter(
    period: Period,
    startEnter: (h: ReturnType<typeof createHarness>) => Promise<unknown>,
    expectedDate: string,
    liveBarT = kst("2026-11-09T14:55:00"),
  ) {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    h.controller.apply(h.view(period));
    h.normal.shift()!.resolve(pageOf(period, [bar(liveBarT)]));
    await flush();

    const entering = startEnter(h);
    expect(h.jumps).toHaveLength(1);
    expect(h.jumps[0]!.q).toMatchObject({ period, date: expectedDate });
    h.jumps.length = 0;

    h.controller.apply(h.view(period, {}, { regularHoursOnly: true }));
    expect(await entering).toBe("cancelled");
    expect(h.normal).toHaveLength(0);
    expect(h.jumps).toHaveLength(1);
    expect(h.jumps[0]!.q).toMatchObject({ period, date: expectedDate, regularHours: true });
    expect(h.jumps[0]!.q.before).toBeUndefined();
    return h;
  }

  test("jumpToDate 진입 응답 대기 중 regularHoursOnly를 전환해도 목표 날짜 바로가기 모드를 유지한다", async () => {
    const h = await startRegularToggleDuringJumpEnter("5m", (harness) => harness.controller.jumpToDate("2026-11-05"), "2026-11-05");
    expect(h.controller.jumpBadgeState()).toMatchObject({ date: "2026-11-05", receiving: true });

    const pastBars = [bar(kst("2026-11-05T14:00:00")), bar(kst("2026-11-05T15:25:00"))];
    h.jumps.shift()!.resolve(jumpPage("5m", "2026-11-05", pastBars, null));
    await flush();

    expect(h.statuses.at(-1)?.kind).toBe("ready");
    expect(h.controller.jumpBadgeState()).toMatchObject({ date: "2026-11-05", viewingDate: "2026-11-05", receiving: false });
    expect(fakeRange).not.toBeNull();
    expect(fakeTimes[Math.min(fakeTimes.length - 1, Math.round(fakeRange!.to))]).toBe(toChartTime(kst("2026-11-05T15:25:00")));
    expect(h.notices).toEqual([]);
    h.controller.dispose();
  });

  test("forceMode: true jumpTo 진입 응답 대기 중 regularHoursOnly를 전환해 첫 페이지가 필터로 비어도 목표 구간까지 이어 받은 뒤 ready를 낸다", async () => {
    const h = await startRegularToggleDuringJumpEnter(
      "1m",
      (harness) => harness.controller.jumpTo({
        date: "2026-11-05",
        interval: barInterval(kst("2026-11-05T09:30:00"), "5m"),
        forceMode: true,
      }),
      "2026-11-05",
      kst("2026-11-09T14:59:00"),
    );

    const afterHoursT = kst("2026-11-05T15:40:00");
    h.jumps.shift()!.resolve(jumpPage("1m", "2026-11-05", [bar(afterHoursT)], afterHoursT));
    await flush();
    expect(h.statuses.at(-1)?.kind).toBe("loading");
    expect(h.jumps).toHaveLength(1);
    expect(h.jumps[0]!.q).toMatchObject({ period: "1m", date: "2026-11-05", regularHours: true, before: afterHoursT });

    const afternoonT = kst("2026-11-05T14:00:00");
    h.jumps.shift()!.resolve(jumpPage("1m", "2026-11-05", [bar(afternoonT), bar(kst("2026-11-05T14:01:00"))], afternoonT));
    await flush();
    expect(h.statuses.at(-1)?.kind).toBe("loading");
    expect(h.jumps).toHaveLength(1);
    expect(h.jumps[0]!.q).toMatchObject({ period: "1m", date: "2026-11-05", regularHours: true, before: afternoonT });

    h.jumps.shift()!.resolve(jumpPage("1m", "2026-11-05", [bar(kst("2026-11-05T09:30:00")), bar(kst("2026-11-05T09:34:00"))], null));
    await flush();

    expect(h.statuses.at(-1)?.kind).toBe("ready");
    expect(h.controller.jumpBadgeState()).toMatchObject({ date: "2026-11-05", receiving: false });
    expect(fakeRange).not.toBeNull();
    expect(fakeTimes[Math.round(fakeRange!.to)]).toBe(toChartTime(kst("2026-11-05T09:34:00")));
    expect(h.notices).toEqual([]);
    h.controller.dispose();
  });

  test("일반 jumpTo 진입 응답 대기 중 regularHoursOnly를 전환해도 목표 날짜와 구간을 유지한다", async () => {
    const h = await startRegularToggleDuringJumpEnter(
      "1m",
      (harness) => harness.controller.jumpTo({
        date: "2026-11-05",
        interval: barInterval(kst("2026-11-05T09:30:00"), "5m"),
      }),
      "2026-11-05",
      kst("2026-11-09T14:59:00"),
    );

    h.jumps.shift()!.resolve(jumpPage("1m", "2026-11-05", [
      bar(kst("2026-11-05T09:30:00")),
      bar(kst("2026-11-05T09:34:00")),
      bar(kst("2026-11-05T15:29:00")),
    ], null));
    await flush();

    expect(h.statuses.at(-1)?.kind).toBe("ready");
    expect(h.controller.jumpBadgeState()).toMatchObject({ date: "2026-11-05", receiving: false });
    expect(fakeRange).not.toBeNull();
    expect(fakeTimes[Math.round(fakeRange!.to)]).toBe(toChartTime(kst("2026-11-05T09:34:00")));
    h.controller.dispose();
  });

  test("기존 바로가기 모드에서 다른 날짜로 진입 대기 중 regularHoursOnly를 전환하면 새 목표 날짜를 유지한다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    h.controller.apply(h.view("5m"));
    h.normal.shift()!.resolve(pageOf("5m", [bar(kst("2026-11-09T14:55:00"))]));
    await flush();

    const first = h.controller.jumpToDate("2026-11-05");
    h.jumps.shift()!.resolve(jumpPage("5m", "2026-11-05", [bar(kst("2026-11-05T15:25:00"))], null));
    expect(await first).toBe("moved");

    const enteringNext = h.controller.jumpToDate("2026-11-04");
    expect(h.jumps).toHaveLength(1);
    expect(h.jumps[0]!.q).toMatchObject({ period: "5m", date: "2026-11-04" });
    h.jumps.length = 0;

    h.controller.apply(h.view("5m", {}, { regularHoursOnly: true }));
    expect(await enteringNext).toBe("cancelled");
    expect(h.normal).toHaveLength(0);
    expect(h.jumps).toHaveLength(1);
    expect(h.jumps[0]!.q).toMatchObject({ period: "5m", date: "2026-11-04", regularHours: true });

    h.jumps.shift()!.resolve(jumpPage("5m", "2026-11-04", [bar(kst("2026-11-04T15:25:00"))], null));
    await flush();

    expect(h.statuses.at(-1)?.kind).toBe("ready");
    expect(h.controller.jumpBadgeState()).toMatchObject({ date: "2026-11-04", viewingDate: "2026-11-04", receiving: false });
    expect(fakeRange).not.toBeNull();
    expect(fakeTimes[Math.min(fakeTimes.length - 1, Math.round(fakeRange!.to))]).toBe(toChartTime(kst("2026-11-04T15:25:00")));
    h.controller.dispose();
  });
});

describe("ChartController 바로가기 점프 제어 흐름 회귀", () => {

  test("mode 진입 첫 페이지에 목표 시각이 없으면 이전 페이지를 기다린 뒤 위치를 맞추고 moved를 반환한다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    h.controller.apply(h.view("1m"));
    h.normal.shift()!.resolve(pageOf("1m", [bar(kst("2026-11-09T14:58:00")), bar(kst("2026-11-09T14:59:00"))]));
    await flush();

    const targetTime = kst("2026-11-05T09:30:00");
    let settled: string | null = null;
    const promise = h.controller.jumpTo({
      date: "2026-11-05",
      interval: barInterval(targetTime, "5m"),
    }).then((outcome) => {
      settled = outcome;
      return outcome;
    });

    expect(h.jumps).toHaveLength(1);
    expect(h.jumps[0]!.q).toMatchObject({ period: "1m", date: "2026-11-05" });
    expect(h.jumps[0]!.q.before).toBeUndefined();
    const page1 = [bar(kst("2026-11-05T13:00:00")), bar(kst("2026-11-05T13:01:00"))];
    h.jumps.shift()!.resolve(jumpPage("1m", "2026-11-05", page1, page1[0]!.t));
    await flush();

    expect(settled).toBeNull();
    expect(h.jumps).toHaveLength(1);
    expect(h.jumps[0]!.q).toMatchObject({ period: "1m", date: "2026-11-05", before: page1[0]!.t });

    const page2 = [bar(kst("2026-11-05T09:29:00")), bar(kst("2026-11-05T09:30:00")), bar(kst("2026-11-05T09:34:00")), bar(kst("2026-11-05T09:35:00"))];
    h.jumps.shift()!.resolve(jumpPage("1m", "2026-11-05", page2, null));
    await flush();

    expect(await promise).toBe("moved");
    expect(h.statuses.at(-1)?.kind).toBe("ready");
    expect(fakeRange).not.toBeNull();
    expect(fakeTimes[Math.round(fakeRange!.to)]).toBe(toChartTime(kst("2026-11-05T09:34:00")));
    h.controller.dispose();
  });

  test("같은 기준일 바로가기 모드에서 더 이른 시각으로 점프하면 기존 모드에서 과거 페이지를 이어 받아 이동한다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    h.controller.apply(h.view("1m"));
    h.normal.shift()!.resolve(pageOf("1m", [bar(kst("2026-11-09T14:58:00")), bar(kst("2026-11-09T14:59:00"))]));
    await flush();

    const firstJump = h.controller.jumpTo({
      date: "2026-11-05",
      interval: barInterval(kst("2026-11-05T14:00:00"), "5m"),
    });
    const afternoon = [bar(kst("2026-11-05T13:00:00")), bar(kst("2026-11-05T14:04:00")), bar(kst("2026-11-05T15:00:00"))];
    h.jumps.shift()!.resolve(jumpPage("1m", "2026-11-05", afternoon, afternoon[0]!.t));
    expect(await firstJump).toBe("moved");

    const earlierJump = h.controller.jumpTo({
      date: "2026-11-05",
      interval: barInterval(kst("2026-11-05T09:30:00"), "5m"),
    });
    await flush();

    expect(h.jumps).toHaveLength(1);
    expect(h.jumps[0]!.q).toMatchObject({ period: "1m", date: "2026-11-05", before: afternoon[0]!.t });
    const morning = [bar(kst("2026-11-05T09:30:00")), bar(kst("2026-11-05T09:34:00")), bar(kst("2026-11-05T09:35:00"))];
    h.jumps.shift()!.resolve(jumpPage("1m", "2026-11-05", morning, null));
    await flush();

    expect(await earlierJump).toBe("moved");
    expect(fakeRange).not.toBeNull();
    expect(fakeTimes[Math.round(fakeRange!.to)]).toBe(toChartTime(kst("2026-11-05T09:34:00")));
    h.controller.dispose();
  });

  test("과거 바로가기 모드에서 오늘 시각으로 점프하면 endMode 완료와 과거 이어 받기 뒤 목표 시각에 맞춘다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    h.controller.apply(h.view("1m"));
    h.normal.shift()!.resolve(pageOf("1m", [bar(kst("2026-11-09T14:58:00")), bar(kst("2026-11-09T14:59:00"))]));
    await flush();

    const enterPast = h.controller.jumpTo({
      date: "2026-11-05",
      interval: barInterval(kst("2026-11-05T14:00:00"), "5m"),
    });
    h.jumps.shift()!.resolve(jumpPage("1m", "2026-11-05", [bar(kst("2026-11-05T14:00:00")), bar(kst("2026-11-05T14:04:00"))], null));
    expect(await enterPast).toBe("moved");

    let settled: string | null = null;
    const toTodayMorning = h.controller.jumpTo({
      date: "2026-11-09",
      interval: barInterval(kst("2026-11-09T09:30:00"), "5m"),
    }).then((outcome) => {
      settled = outcome;
      return outcome;
    });
    await flush();

    expect(settled).toBeNull();
    expect(h.normal).toHaveLength(1);
    expect(h.normal[0]!.q.before).toBeUndefined();

    const todayPage1 = [bar(kst("2026-11-09T13:00:00")), bar(kst("2026-11-09T15:00:00"))];
    h.normal.shift()!.resolve(pageOf("1m", todayPage1, todayPage1[0]!.t));
    await flush();

    expect(settled).toBeNull();
    expect(h.normal).toHaveLength(1);
    expect(h.normal[0]!.q.before).toBe(todayPage1[0]!.t);

    const todayPage2 = [bar(kst("2026-11-09T09:29:00")), bar(kst("2026-11-09T09:34:00")), bar(kst("2026-11-09T09:35:00"))];
    h.normal.shift()!.resolve(pageOf("1m", todayPage2, null));
    await flush();

    expect(await toTodayMorning).toBe("moved");
    expect(h.statuses.at(-1)?.kind).toBe("ready");
    expect(h.controller.jumpBadgeState()).toBeNull();
    expect(fakeRange).not.toBeNull();
    expect(fakeTimes[Math.round(fakeRange!.to)]).toBe(toChartTime(kst("2026-11-09T09:34:00")));
    h.controller.dispose();
  });

  test("과거 바로가기 모드에서 오늘로 점프할 때 일반 페이지 요청이 실패하면 failed를 반환한다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    h.controller.apply(h.view("1m"));
    h.normal.shift()!.resolve(pageOf("1m", [bar(kst("2026-11-09T14:58:00"))]));
    await flush();

    const enterPast = h.controller.jumpTo({
      date: "2026-11-05",
      interval: barInterval(kst("2026-11-05T14:00:00"), "5m"),
    });
    h.jumps.shift()!.resolve(jumpPage("1m", "2026-11-05", [bar(kst("2026-11-05T14:04:00"))], null));
    expect(await enterPast).toBe("moved");

    const toToday = h.controller.jumpTo({
      date: "2026-11-09",
      interval: barInterval(kst("2026-11-09T14:00:00"), "5m"),
    });
    await flush();
    h.normal.shift()!.reject(new Error("network"));
    expect(await toToday).toBe("failed");
    expect(h.statuses.at(-1)?.kind).toBe("error");
    h.controller.dispose();
  });

  test("regularHoursOnly에서 mode 진입 첫 페이지가 장외 봉뿐이어도 이전 페이지를 이어 받아 위치를 맞춘다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    h.controller.apply(h.view("1m", {}, { regularHoursOnly: true }));
    h.normal.shift()!.resolve(pageOf("1m", [bar(kst("2026-11-09T14:58:00"))]));
    await flush();

    const promise = h.controller.jumpTo({
      date: "2026-11-05",
      interval: barInterval(kst("2026-11-05T09:30:00"), "5m"),
    });
    h.jumps.shift()!.resolve(jumpPage("1m", "2026-11-05", [bar(kst("2026-11-05T15:40:00"))], kst("2026-11-05T15:40:00")));
    await flush();

    expect(h.jumps).toHaveLength(1);
    h.jumps.shift()!.resolve(jumpPage("1m", "2026-11-05", [bar(kst("2026-11-05T14:00:00"))], kst("2026-11-05T14:00:00")));
    await flush();

    expect(h.statuses.at(-1)?.kind).toBe("loading");
    expect(h.jumps).toHaveLength(1);
    h.jumps.shift()!.resolve(jumpPage("1m", "2026-11-05", [bar(kst("2026-11-05T09:30:00")), bar(kst("2026-11-05T09:34:00"))], null));
    await flush();

    expect(await promise).toBe("moved");
    expect(h.statuses.at(-1)?.kind).toBe("ready");
    expect(fakeRange).not.toBeNull();
    expect(fakeTimes[Math.round(fakeRange!.to)]).toBe(toChartTime(kst("2026-11-05T09:34:00")));
    h.controller.dispose();
  });

  test.each([
    { where: "과거 날짜", edge: 0 },
    { where: "오늘 앞 시각", edge: 1 },
  ])("keepDateOnPeriodChange가 꺼져 있으면 과거로 끈 분봉을 다른 분봉으로 바꿔도 바로가기 모드 없이 최신 봉을 보인다: $where", async ({ edge }) => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    h.controller.apply(h.view("5m", { keepDateOnPeriodChange: false }));
    h.normal.shift()!.resolve(pageOf("5m", [
      bar(kst("2026-11-06T14:00:00")),
      bar(kst("2026-11-09T09:30:00")),
      bar(kst("2026-11-09T14:55:00")),
    ]));
    await flush();

    fakeRange = { from: 0, to: edge };
    h.controller.apply(h.view("1m", { keepDateOnPeriodChange: false }));
    expect(h.jumps).toHaveLength(0);
    expect(h.normal).toHaveLength(1);
    const bars1m = [
      bar(kst("2026-11-06T14:04:00")),
      bar(kst("2026-11-09T09:34:00")),
      bar(kst("2026-11-09T14:59:00")),
    ];
    h.normal.shift()!.resolve(pageOf("1m", bars1m));
    await flush();
    expect(h.statuses.at(-1)?.kind).toBe("ready");
    expect(h.controller.jumpBadgeState()).toBeNull();
    expect(fakeRange!.to).toBeGreaterThanOrEqual(bars1m.length - 1);
    h.controller.dispose();
  });

  test("Q2: keepDateOnPeriodChange가 켜져 있으면 실시간 분봉끼리 전환은 과거 날도 일반 조회로 이어 받아 실시간을 유지하고 위치를 맞춘다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    const bars5m = [
      bar(kst("2026-11-06T14:00:00")),
      bar(kst("2026-11-09T09:30:00")),
      bar(kst("2026-11-09T14:55:00")),
    ];
    h.controller.apply(h.view("5m", { keepDateOnPeriodChange: true }));
    h.normal.shift()!.resolve(pageOf("5m", bars5m));
    await flush();

    fakeRange = { from: 0, to: 1 };
    h.controller.apply(h.view("1m", { keepDateOnPeriodChange: true }));
    expect(h.jumps).toHaveLength(0);
    expect(h.normal).toHaveLength(1);
    const bars1mToday = [
      bar(kst("2026-11-09T09:30:00")),
      bar(kst("2026-11-09T09:34:00")),
      bar(kst("2026-11-09T14:59:00")),
    ];
    h.normal.shift()!.resolve(pageOf("1m", bars1mToday));
    await flush();
    expect(h.controller.jumpBadgeState()).toBeNull();
    expect(fakeTimes[Math.round(fakeRange!.to)]).toBe(toChartTime(kst("2026-11-09T09:34:00")));

    h.controller.apply(h.view("5m", { keepDateOnPeriodChange: true }));
    h.normal.shift()!.resolve(pageOf("5m", bars5m));
    await flush();

    fakeRange = { from: 0, to: 0 };
    h.controller.apply(h.view("1m", { keepDateOnPeriodChange: true }));
    expect(h.jumps).toHaveLength(0);
    expect(h.normal).toHaveLength(1);
    expect(h.normal[0]!.q).toMatchObject({ period: "1m" });
    const latest1m = kst("2026-11-09T14:59:00");
    const firstToday1m = kst("2026-11-09T09:00:00");
    h.normal.shift()!.resolve(pageOf("1m", [bar(firstToday1m), bar(latest1m)], firstToday1m));
    await flush();

    expect(h.jumps).toHaveLength(0);
    expect(h.normal).toHaveLength(1);
    expect(h.normal[0]!.q).toMatchObject({ period: "1m", before: firstToday1m });
    const past1m = [bar(kst("2026-11-06T14:00:00")), bar(kst("2026-11-06T14:04:00"))];
    h.normal.shift()!.resolve(pageOf("1m", past1m, null));
    await flush();

    expect(h.jumps).toHaveLength(0);
    expect(h.controller.jumpBadgeState()).toBeNull();
    expect(fakeTimes[Math.round(fakeRange!.to)]).toBe(toChartTime(kst("2026-11-06T14:04:00")));
    expect(fakeTimes.at(-1)).toBe(toChartTime(latest1m));
    expect(h.statuses.at(-1)).toMatchObject({ kind: "ready", latest: { t: latest1m } });
    h.controller.dispose();
  });

  test("실시간 분봉 1m->3m->5m를 로딩·정착 중 빠르게 전환해도 실시간을 유지하며 최초 과거 구간에 맞춘다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    const bars1m = [
      bar(kst("2026-11-06T14:00:00")),
      bar(kst("2026-11-06T14:02:00")),
      bar(kst("2026-11-09T14:59:00")),
    ];
    h.controller.apply(h.view("1m"));
    h.normal.shift()!.resolve(pageOf("1m", bars1m));
    await flush();

    fakeRange = { from: 0, to: 1 };
    h.controller.apply(h.view("3m"));
    expect(h.jumps).toHaveLength(0);
    const today3m = kst("2026-11-09T09:00:00");
    h.normal.shift()!.resolve(pageOf("3m", [bar(today3m), bar(kst("2026-11-09T14:57:00"))], today3m));
    await flush();
    expect(h.normal).toHaveLength(1);
    expect(h.normal[0]!.q).toMatchObject({ period: "3m", before: today3m });

    h.controller.apply(h.view("5m"));
    expect(h.jumps).toHaveLength(0);
    const req5m = h.normal.find((pending) => pending.q.period === "5m")!;
    const bars5m = [
      bar(kst("2026-11-06T13:55:00")),
      bar(kst("2026-11-06T14:00:00")),
      bar(kst("2026-11-09T14:55:00")),
    ];
    req5m.resolve(pageOf("5m", bars5m, null));
    await flush();

    expect(h.jumps).toHaveLength(0);
    expect(h.controller.jumpBadgeState()).toBeNull();
    expect(fakeTimes[Math.round(fakeRange!.to)]).toBe(toChartTime(kst("2026-11-06T14:00:00")));

    h.normal.length = 0;
    fakeRange = { from: 0, to: 1 };
    h.controller.apply(h.view("3m"));
    expect(h.normal).toHaveLength(1);
    expect(h.jumps).toHaveLength(0);
    h.controller.apply(h.view("1m"));
    expect(h.jumps).toHaveLength(0);
    const req1m = h.normal.find((pending) => pending.q.period === "1m")!;
    req1m.resolve(pageOf("1m", bars1m, null));
    await flush();

    expect(h.jumps).toHaveLength(0);
    expect(h.controller.jumpBadgeState()).toBeNull();
    expect(fakeTimes[Math.round(fakeRange!.to)]).toBe(toChartTime(kst("2026-11-06T14:02:00")));
    h.controller.dispose();
  });

  test("실시간 분봉 이어 받기가 12페이지 한도를 넘으면 최신 봉으로 돌아가고 한도 초과를 알린다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    const targetDate = "2026-10-15";
    const targetT = kst("2026-10-15T10:00:00");
    h.controller.apply(h.view("1m"));
    h.normal.shift()!.resolve(pageOf("1m", [bar(targetT), bar(kst("2026-11-09T14:59:00"))]));
    await flush();

    fakeRange = { from: 0, to: 0 };
    h.controller.apply(h.view("3m"));
    const initialBars3m = Array.from({ length: 80 }, (_, i) => bar(kst("2026-11-09T11:00:00") + i * 180));
    const initial3m = initialBars3m[0]!.t;
    h.normal.shift()!.resolve(pageOf("3m", initialBars3m, initial3m));
    await flush();

    let cursor = initial3m;
    let olderRequests = 0;
    for (let i = 0; i < 12; i += 1) {
      expect(h.normal).toHaveLength(1);
      expect(h.normal[0]!.q).toMatchObject({ period: "3m", before: cursor });
      olderRequests += 1;
      cursor -= 180;
      h.normal.shift()!.resolve(pageOf("3m", [bar(cursor)], cursor));
      await flush();
    }

    expect(olderRequests).toBe(12);
    expect(h.normal).toHaveLength(0);
    expect(h.jumps).toHaveLength(0);
    expect(h.controller.jumpBadgeState()).toBeNull();
    expect(h.statuses.at(-1)?.kind).toBe("ready");
    expect(fakeRange!.to).toBeGreaterThanOrEqual(fakeTimes.length - 1);
    expect(h.notices).toEqual([periodKeepCappedNotice(targetDate, "3m")]);
    h.controller.dispose();
  });

  test("12번째 과거 페이지의 nextBefore가 null이면 한도 초과가 아니라 empty 알림을 띄운다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    const targetDate = "2026-10-15";
    h.controller.apply(h.view("1m"));
    h.normal.shift()!.resolve(pageOf("1m", [bar(kst("2026-10-15T10:00:00")), bar(kst("2026-11-09T14:59:00"))]));
    await flush();

    fakeRange = { from: 0, to: 0 };
    h.controller.apply(h.view("3m"));
    const initial3m = kst("2026-11-09T14:00:00");
    h.normal.shift()!.resolve(pageOf("3m", [bar(initial3m)], initial3m));
    await flush();

    let cursor = initial3m;
    for (let i = 0; i < 12; i += 1) {
      expect(h.normal).toHaveLength(1);
      cursor -= 180;
      h.normal.shift()!.resolve(pageOf("3m", [bar(cursor)], i === 11 ? null : cursor));
      await flush();
    }

    expect(h.normal).toHaveLength(0);
    expect(h.jumps).toHaveLength(0);
    expect(h.controller.jumpBadgeState()).toBeNull();
    expect(h.notices).toEqual([periodKeepNotice("empty", targetDate, "3m")]);
    h.controller.dispose();
  });

  test("12번째 과거 페이지 요청이 실패하면 한도 초과가 아니라 failed 알림을 띄운다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    const targetDate = "2026-10-15";
    h.controller.apply(h.view("1m"));
    h.normal.shift()!.resolve(pageOf("1m", [bar(kst("2026-10-15T10:00:00")), bar(kst("2026-11-09T14:59:00"))]));
    await flush();

    fakeRange = { from: 0, to: 0 };
    h.controller.apply(h.view("3m"));
    const initial3m = kst("2026-11-09T14:00:00");
    h.normal.shift()!.resolve(pageOf("3m", [bar(initial3m)], initial3m));
    await flush();

    let cursor = initial3m;
    for (let i = 0; i < 12; i += 1) {
      expect(h.normal).toHaveLength(1);
      if (i === 11) {
        h.normal.shift()!.reject(new Error("network"));
      } else {
        cursor -= 180;
        h.normal.shift()!.resolve(pageOf("3m", [bar(cursor)], cursor));
      }
      await flush();
    }

    expect(h.normal).toHaveLength(0);
    expect(h.jumps).toHaveLength(0);
    expect(h.controller.jumpBadgeState()).toBeNull();
    expect(h.notices).toEqual([periodKeepNotice("failed", targetDate, "3m")]);
    h.controller.dispose();
  });

  test("Q1: 바로가기 모드에서 더 이른 날로 끈 뒤 분봉 주기를 바꿔도 기준일 activeDate는 유지되고 viewingDate가 따라간다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    h.controller.apply(h.view("5m", { keepDateOnPeriodChange: false }));
    h.normal.shift()!.resolve(pageOf("5m", [bar(kst("2026-11-09T14:55:00"))]));
    await flush();

    const entered = h.controller.jumpToDate("2026-11-05");
    const multiDay5m = [
      bar(kst("2026-11-03T10:00:00")),
      bar(kst("2026-11-04T10:00:00")),
      bar(kst("2026-11-05T15:25:00")),
    ];
    h.jumps.shift()!.resolve(jumpPage("5m", "2026-11-05", multiDay5m, null));
    expect(await entered).toBe("moved");
    expect(h.controller.jumpBadgeState()).toMatchObject({ date: "2026-11-05", viewingDate: "2026-11-05" });

    fakeRange = { from: 0, to: 0 };
    for (const listener of rangeListeners) listener();
    expect(h.controller.jumpBadgeState()).toMatchObject({ date: "2026-11-05", viewingDate: "2026-11-03" });

    h.controller.apply(h.view("1m", { keepDateOnPeriodChange: false }));
    expect(h.jumps).toHaveLength(1);
    expect(h.jumps[0]!.q).toMatchObject({ period: "1m", date: "2026-11-05" });
    const page1 = [bar(kst("2026-11-05T15:29:00"))];
    h.jumps.shift()!.resolve(jumpPage("1m", "2026-11-05", page1, page1[0]!.t));
    await flush();

    expect(h.jumps).toHaveLength(1);
    expect(h.jumps[0]!.q).toMatchObject({ period: "1m", date: "2026-11-05", before: page1[0]!.t });
    const page2 = [bar(kst("2026-11-03T10:00:00")), bar(kst("2026-11-03T10:04:00"))];
    h.jumps.shift()!.resolve(jumpPage("1m", "2026-11-05", page2, null));
    await flush();

    expect(h.controller.jumpBadgeState()).toMatchObject({ date: "2026-11-05", viewingDate: "2026-11-03" });
    expect(fakeTimes[Math.round(fakeRange!.to)]).toBe(toChartTime(kst("2026-11-03T10:04:00")));
    h.controller.dispose();
  });

  test("Q3: stepJumpDate는 실시간에서 전 거래일 바로가기 모드로 진입하고 오늘에 닿으면 실시간으로 돌아온다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    const normalBars = [
      bar(kst("2026-11-06T15:25:00")),
      bar(kst("2026-11-09T14:55:00")),
    ];
    h.controller.apply(h.view("5m", { keepDateOnPeriodChange: false }));
    h.normal.shift()!.resolve(pageOf("5m", normalBars));
    await flush();

    expect(await h.controller.stepJumpDate(1)).toEqual({ date: "2026-11-09", outcome: "noop" });

    const prevStep = h.controller.stepJumpDate(-1);
    expect(h.jumps).toHaveLength(1);
    expect(h.jumps[0]!.q).toMatchObject({ period: "5m", date: "2026-11-06" });
    h.jumps.shift()!.resolve(jumpPage("5m", "2026-11-06", [bar(kst("2026-11-06T15:25:00"))], null));
    expect(await prevStep).toEqual({ date: "2026-11-06", outcome: "moved" });
    expect(h.controller.jumpBadgeState()?.date).toBe("2026-11-06");

    const nextStep = await h.controller.stepJumpDate(1);
    expect(nextStep).toEqual({ date: "2026-11-09", outcome: "live" });
    expect(h.controller.jumpBadgeState()).toMatchObject({ date: "2026-11-06", receiving: false, returningToLive: true });
    expect(h.normal).toHaveLength(1);
    h.normal.shift()!.resolve(pageOf("5m", normalBars));
    await flush();
    expect(h.controller.jumpBadgeState()).toBeNull();
    expect(h.statuses.at(-1)?.kind).toBe("ready");
    h.controller.dispose();
  });

  test("jumpToDate는 일반 봉에 이미 있는 과거 날짜도 바로가기 모드로 진입하고 오늘 날짜는 모드를 끝낸다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    const normalBars = [
      bar(kst("2026-11-06T15:25:00")),
      bar(kst("2026-11-09T14:55:00")),
    ];
    h.controller.apply(h.view("5m"));
    h.normal.shift()!.resolve(pageOf("5m", normalBars));
    await flush();

    const enter = h.controller.jumpToDate("2026-11-06");
    expect(h.jumps).toHaveLength(1);
    expect(h.jumps[0]!.q).toMatchObject({ period: "5m", date: "2026-11-06" });
    h.jumps.shift()!.resolve(jumpPage("5m", "2026-11-06", [bar(kst("2026-11-06T15:25:00"))], null));
    expect(await enter).toBe("moved");
    expect(h.controller.jumpBadgeState()?.date).toBe("2026-11-06");

    expect(await h.controller.jumpToDate("2026-11-09")).toBe("live");
    expect(h.controller.jumpBadgeState()).toMatchObject({ date: "2026-11-06", receiving: false, returningToLive: true });
    expect(h.normal).toHaveLength(1);
    h.normal.shift()!.resolve(pageOf("5m", normalBars));
    await flush();
    expect(h.controller.jumpBadgeState()).toBeNull();
    h.controller.dispose();
  });

  test("휴장일 점프 뒤 stepJumpDate(-1)은 실제 마지막 봉 날짜 기준으로 한 거래일 더 내려간다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    h.controller.apply(h.view("5m"));
    h.normal.shift()!.resolve(pageOf("5m", [bar(kst("2026-11-09T14:55:00"))]));
    await flush();

    const holiday = h.controller.jumpToDate("2026-11-05");
    h.jumps.shift()!.resolve(jumpPage("5m", "2026-11-05", [bar(kst("2026-11-04T15:25:00"))], null));
    expect(await holiday).toBe("previous");

    const stepBack = h.controller.stepJumpDate(-1);
    expect(h.jumps).toHaveLength(1);
    expect(h.jumps[0]!.q).toMatchObject({ period: "5m", date: "2026-11-03" });
    h.jumps.shift()!.resolve(jumpPage("5m", "2026-11-03", [bar(kst("2026-11-03T15:25:00"))], null));
    expect(await stepBack).toEqual({ date: "2026-11-03", outcome: "moved" });
    h.controller.dispose();
  });

  test("첫 과거 이동 요청이 끝나기 전에 stepJumpDate(-1)을 연타하면 진행 중 기준일에서 한 거래일 더 내려간다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    h.controller.apply(h.view("5m"));
    h.normal.shift()!.resolve(pageOf("5m", [bar(kst("2026-11-09T14:55:00"))]));
    await flush();

    const first = h.controller.stepJumpDate(-1);
    const second = h.controller.stepJumpDate(-1);

    expect(h.jumps.map((pending) => pending.q.date)).toEqual(["2026-11-06", "2026-11-05"]);
    expect(await first).toEqual({ date: "2026-11-06", outcome: "cancelled" });

    h.jumps[1]!.resolve(jumpPage("5m", "2026-11-05", [bar(kst("2026-11-05T15:25:00"))], null));
    expect(await second).toEqual({ date: "2026-11-05", outcome: "moved" });
    expect(h.controller.jumpBadgeState()?.date).toBe("2026-11-05");
    h.controller.dispose();
  });

  test("과거 날짜 진입이 진행 중일 때 stepJumpDate(1)은 실시간이 아니라 다음 거래일로 이동한다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    h.controller.apply(h.view("5m"));
    h.normal.shift()!.resolve(pageOf("5m", [bar(kst("2026-11-09T14:55:00"))]));
    await flush();

    const entering = h.controller.jumpToDate("2026-11-05");
    expect(h.jumps.map((pending) => pending.q.date)).toEqual(["2026-11-05"]);

    const forward = h.controller.stepJumpDate(1);
    expect(h.jumps.map((pending) => pending.q.date)).toEqual(["2026-11-05", "2026-11-06"]);
    expect(await entering).toBe("cancelled");

    h.jumps[1]!.resolve(jumpPage("5m", "2026-11-06", [bar(kst("2026-11-06T15:25:00"))], null));
    expect(await forward).toEqual({ date: "2026-11-06", outcome: "moved" });
    expect(h.controller.jumpBadgeState()?.date).toBe("2026-11-06");
    h.controller.dispose();
  });

  test("일봉 차트에서 stepJumpDate는 시점 차단으로 앞뒤 거래일을 이동하고 returnToLive로 최신 봉에 복귀한다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    const daily = [
      bar(kst("2026-11-04T00:00:00")),
      bar(kst("2026-11-05T00:00:00")),
      bar(kst("2026-11-06T00:00:00")),
      bar(kst("2026-11-09T00:00:00")),
    ];
    h.controller.apply(h.view("D"));
    h.normal.shift()!.resolve(pageOf("D", daily));
    await flush();

    expect(await h.controller.stepJumpDate(1)).toEqual({ date: "2026-11-09", outcome: "noop" });

    expect(await h.controller.stepJumpDate(-1)).toEqual({ date: "2026-11-06", outcome: "moved" });
    expect(fakeTimes.at(-1)).toBe(toChartTime(kst("2026-11-06T00:00:00")));
    expect(h.controller.jumpBadgeState()?.date).toBe("2026-11-06");

    expect(await h.controller.stepJumpDate(-1)).toEqual({ date: "2026-11-05", outcome: "moved" });
    expect(fakeTimes.at(-1)).toBe(toChartTime(kst("2026-11-05T00:00:00")));
    expect(h.controller.jumpBadgeState()?.date).toBe("2026-11-05");

    expect(await h.controller.stepJumpDate(1)).toEqual({ date: "2026-11-06", outcome: "moved" });
    expect(fakeTimes.at(-1)).toBe(toChartTime(kst("2026-11-06T00:00:00")));
    expect(h.controller.jumpBadgeState()?.date).toBe("2026-11-06");

    h.controller.returnToLive();
    expect(fakeTimes.at(-1)).toBe(toChartTime(kst("2026-11-09T00:00:00")));
    expect(h.controller.jumpBadgeState()).toBeNull();
    expect(fakeRange!.to).toBeGreaterThanOrEqual(daily.length - 1);
    expect(h.jumps).toHaveLength(0);
    h.controller.dispose();
  });

  test("주봉·월봉·휴장일 포함 일봉에서 stepJumpDate는 봉 단위로 이동하고 최신 봉에 닿으면 live를 반환한다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const w = createHarness();
    const weeks = [
      bar(kst("2026-10-26T00:00:00")),
      bar(kst("2026-11-02T00:00:00")),
      bar(kst("2026-11-09T00:00:00")),
    ];
    w.controller.apply(w.view("W"));
    w.normal.shift()!.resolve(pageOf("W", weeks, weeks[0]!.t));
    await flush();

    expect(await w.controller.stepJumpDate(-1)).toEqual({ date: "2026-11-02", outcome: "moved" });
    expect(fakeTimes[Math.round(fakeRange!.to)]).toBe(toChartTime(kst("2026-11-02T00:00:00")));
    expect(await w.controller.stepJumpDate(1)).toEqual({ date: "2026-11-09", outcome: "live" });
    expect(fakeRange!.to).toBeGreaterThanOrEqual(weeks.length - 1);

    expect(await w.controller.stepJumpDate(-1)).toEqual({ date: "2026-11-02", outcome: "moved" });
    expect(await w.controller.stepJumpDate(-1)).toEqual({ date: "2026-10-26", outcome: "moved" });
    const extendedPrev = w.controller.stepJumpDate(-1);
    expect(w.normal).toHaveLength(1);
    expect(w.normal[0]!.q.before).toBe(weeks[0]!.t);
    w.normal.shift()!.resolve(pageOf("W", [bar(kst("2026-10-19T00:00:00"))], null));
    expect(await extendedPrev).toEqual({ date: "2026-10-19", outcome: "moved" });
    expect(fakeTimes[Math.round(fakeRange!.to)]).toBe(toChartTime(kst("2026-10-19T00:00:00")));
    w.controller.dispose();

    const m = createHarness();
    const months = [
      bar(kst("2026-09-01T00:00:00")),
      bar(kst("2026-10-01T00:00:00")),
      bar(kst("2026-11-01T00:00:00")),
    ];
    m.controller.apply(m.view("M"));
    m.normal.shift()!.resolve(pageOf("M", months));
    await flush();
    expect(await m.controller.stepJumpDate(-1)).toEqual({ date: "2026-10-01", outcome: "moved" });
    expect(fakeTimes[Math.round(fakeRange!.to)]).toBe(toChartTime(kst("2026-10-01T00:00:00")));
    expect(await m.controller.stepJumpDate(-1)).toEqual({ date: "2026-09-01", outcome: "moved" });
    expect(fakeTimes[Math.round(fakeRange!.to)]).toBe(toChartTime(kst("2026-09-01T00:00:00")));
    m.controller.dispose();

    const d = createHarness();
    const dailyWithHoliday = [
      bar(kst("2026-11-04T00:00:00")),
      bar(kst("2026-11-05T00:00:00")),
      bar(kst("2026-11-09T00:00:00")),
    ];
    d.controller.apply(d.view("D"));
    d.normal.shift()!.resolve(pageOf("D", dailyWithHoliday));
    await flush();
    expect(await d.controller.stepJumpDate(-1)).toEqual({ date: "2026-11-05", outcome: "moved" });
    expect(fakeTimes.at(-1)).toBe(toChartTime(kst("2026-11-05T00:00:00")));
    expect(await d.controller.stepJumpDate(1)).toEqual({ date: "2026-11-09", outcome: "live" });
    expect(fakeTimes.at(-1)).toBe(toChartTime(kst("2026-11-09T00:00:00")));
    expect(fakeRange!.to).toBeGreaterThanOrEqual(dailyWithHoliday.length - 1);
    d.controller.dispose();
  });

  test("단일 차트 stepJumpDate 진입 중 분봉 주기를 바꾸면 새 주기가 목표 과거 날짜를 이어가고, 교차 차트 jumpTo는 취소한다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    h.controller.apply(h.view("5m", { keepDateOnPeriodChange: false }));
    h.normal.shift()!.resolve(pageOf("5m", [bar(kst("2026-11-09T14:55:00"))]));
    await flush();

    const enteringStep = h.controller.stepJumpDate(-1);
    expect(h.jumps.map((pending) => ({ period: pending.q.period, date: pending.q.date }))).toEqual([
      { period: "5m", date: "2026-11-06" },
    ]);

    h.controller.apply(h.view("1m", { keepDateOnPeriodChange: false }));
    expect(await enteringStep).toEqual({ date: "2026-11-06", outcome: "cancelled" });
    expect(h.jumps.map((pending) => ({ period: pending.q.period, date: pending.q.date }))).toEqual([
      { period: "5m", date: "2026-11-06" },
      { period: "1m", date: "2026-11-06" },
    ]);
    h.jumps[1]!.resolve(jumpPage("1m", "2026-11-06", [bar(kst("2026-11-06T15:29:00"))], null));
    await flush();
    expect(h.controller.jumpBadgeState()?.date).toBe("2026-11-06");
    expect(h.statuses.at(-1)?.kind).toBe("ready");

    const steppingEarlier = h.controller.stepJumpDate(-1);
    expect(h.jumps.at(-1)!.q).toMatchObject({ period: "1m", date: "2026-11-05" });
    h.controller.apply(h.view("3m", { keepDateOnPeriodChange: false }));
    expect(await steppingEarlier).toEqual({ date: "2026-11-05", outcome: "cancelled" });
    expect(h.jumps.at(-1)!.q).toMatchObject({ period: "3m", date: "2026-11-05" });
    h.jumps.at(-1)!.resolve(jumpPage("3m", "2026-11-05", [bar(kst("2026-11-05T15:27:00"))], null));
    await flush();
    expect(h.controller.jumpBadgeState()?.date).toBe("2026-11-05");
    h.controller.dispose();

    const cross = createHarness();
    cross.controller.apply(cross.view("5m"));
    cross.normal.shift()!.resolve(pageOf("5m", [bar(kst("2026-11-09T14:55:00"))]));
    await flush();

    const crossJump = cross.controller.jumpTo({
      date: "2026-11-05",
      interval: barInterval(kst("2026-11-05T14:00:00"), "D"),
    });
    expect(cross.jumps).toHaveLength(1);
    cross.controller.apply(cross.view("1m"));
    expect(await crossJump).toBe("cancelled");
    expect(cross.jumps).toHaveLength(1);
    expect(cross.normal).toHaveLength(1);
    expect(cross.normal[0]!.q.period).toBe("1m");
    cross.normal.shift()!.resolve(pageOf("1m", [bar(kst("2026-11-09T14:59:00"))]));
    await flush();
    expect(cross.controller.jumpBadgeState()).toBeNull();
    cross.controller.dispose();
  });

  test("과거 보기에서 returnToLive 응답 전에 분봉 주기를 바꾸면 새 주기는 실시간으로 열리고 jump를 다시 요청하지 않는다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    h.controller.apply(h.view("5m"));
    h.normal.shift()!.resolve(pageOf("5m", [bar(kst("2026-11-09T14:55:00"))]));
    await flush();

    const entered = h.controller.jumpToDate("2026-11-05");
    const past5m = [bar(kst("2026-11-04T10:00:00")), bar(kst("2026-11-05T15:25:00"))];
    h.jumps.shift()!.resolve(jumpPage("5m", "2026-11-05", past5m, null));
    expect(await entered).toBe("moved");
    fakeRange = { from: 0, to: 0 };

    h.controller.returnToLive();
    expect(h.controller.jumpBadgeState()).toMatchObject({ date: "2026-11-05", receiving: false, returningToLive: true });
    expect(h.normal).toHaveLength(1);
    expect(h.normal[0]!.q.period).toBe("5m");
    expect(h.jumps).toHaveLength(0);

    h.controller.apply(h.view("1m"));
    expect(h.controller.jumpBadgeState()).toBeNull();
    expect(h.jumps).toHaveLength(0);
    expect(h.normal.map((pending) => pending.q.period)).toEqual(["5m", "1m"]);
    h.normal[1]!.resolve(pageOf("1m", [bar(kst("2026-11-09T14:59:00"))]));
    await flush();
    expect(h.controller.jumpBadgeState()).toBeNull();
    expect(h.statuses.at(-1)?.kind).toBe("ready");
    h.controller.dispose();
  });

  test("regularHoursOnly에서 앞 기준일의 늦은 olderUntil 응답이 새 기준일 진입 중 ready를 덮어쓰지 않는다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    h.controller.apply(h.view("5m", {}, { regularHoursOnly: true }));
    h.normal.shift()!.resolve(pageOf("5m", [bar(kst("2026-11-09T14:55:00"))]));
    await flush();

    const first = h.controller.jumpToDate("2026-11-05");
    const afterHours = bar(kst("2026-11-05T15:40:00"));
    h.jumps.shift()!.resolve(jumpPage("5m", "2026-11-05", [afterHours], afterHours.t));
    await flush();

    expect(h.jumps).toHaveLength(1);
    expect(h.jumps[0]!.q).toMatchObject({ date: "2026-11-05", before: afterHours.t });
    const staleOlder = h.jumps.shift()!;

    const second = h.controller.jumpToDate("2026-11-04");
    expect(h.jumps).toHaveLength(1);
    expect(h.jumps[0]!.q).toMatchObject({ date: "2026-11-04" });
    const enteringNext = h.jumps.shift()!;

    const statusCountBeforeStale = h.statuses.length;
    staleOlder.resolve(jumpPage("5m", "2026-11-05", [bar(kst("2026-11-05T14:00:00"))], null));
    await flush();
    expect(await first).toBe("cancelled");
    expect(h.statuses.slice(statusCountBeforeStale).some((status) => status.kind === "ready")).toBe(false);

    enteringNext.resolve(jumpPage("5m", "2026-11-04", [bar(kst("2026-11-04T15:25:00"))], null));
    expect(await second).toBe("moved");
    expect(h.statuses.at(-1)?.kind).toBe("ready");
    expect(h.controller.jumpBadgeState()?.date).toBe("2026-11-04");
    h.controller.dispose();
  });

  test("분기봉 visibleBars가 null이어도 stepJumpDate로 앞뒤 분기를 연달아 이동하고 최신 봉에서 live로 복귀한다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    const quarters = [
      bar(kst("2026-01-01T00:00:00")),
      bar(kst("2026-04-01T00:00:00")),
      bar(kst("2026-07-01T00:00:00")),
      bar(kst("2026-10-01T00:00:00")),
    ];
    h.controller.apply(h.view("Q", {}, { visibleBars: null }));
    h.normal.shift()!.resolve(pageOf("Q", quarters));
    await flush();

    expect(await h.controller.stepJumpDate(-1)).toEqual({ date: "2026-07-01", outcome: "moved" });
    expect(fakeTimes[Math.round(fakeRange!.to)]).toBe(toChartTime(kst("2026-07-01T00:00:00")));

    expect(await h.controller.stepJumpDate(-1)).toEqual({ date: "2026-04-01", outcome: "moved" });
    expect(fakeTimes[Math.round(fakeRange!.to)]).toBe(toChartTime(kst("2026-04-01T00:00:00")));

    expect(await h.controller.stepJumpDate(1)).toEqual({ date: "2026-07-01", outcome: "moved" });
    expect(fakeTimes[Math.round(fakeRange!.to)]).toBe(toChartTime(kst("2026-07-01T00:00:00")));

    expect(await h.controller.stepJumpDate(1)).toEqual({ date: "2026-11-09", outcome: "live" });
    expect(fakeRange!.to).toBeGreaterThanOrEqual(quarters.length - 1);
    h.controller.dispose();
  });

  test("regularHoursOnly에서 앞 기준일의 늦은 olderFailed가 새 기준일 진입 중 error 상태를 방출하지 않는다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    h.controller.apply(h.view("5m", {}, { regularHoursOnly: true }));
    h.normal.shift()!.resolve(pageOf("5m", [bar(kst("2026-11-09T14:55:00"))]));
    await flush();

    const first = h.controller.jumpToDate("2026-11-05");
    const afterHours = bar(kst("2026-11-05T15:40:00"));
    h.jumps.shift()!.resolve(jumpPage("5m", "2026-11-05", [afterHours], afterHours.t));
    await flush();

    expect(h.jumps).toHaveLength(1);
    const staleOlder = h.jumps.shift()!;

    const second = h.controller.jumpToDate("2026-11-04");
    expect(h.jumps).toHaveLength(1);
    const enteringNext = h.jumps.shift()!;

    const statusCountBeforeStale = h.statuses.length;
    staleOlder.reject(new Error("network"));
    await flush();
    expect(await first).toBe("cancelled");
    expect(h.statuses.slice(statusCountBeforeStale).some((status) => status.kind === "error")).toBe(false);

    enteringNext.resolve(jumpPage("5m", "2026-11-04", [bar(kst("2026-11-04T15:25:00"))], null));
    expect(await second).toBe("moved");
    expect(h.statuses.at(-1)?.kind).toBe("ready");
    expect(h.controller.jumpBadgeState()?.date).toBe("2026-11-04");
    h.controller.dispose();
  });

  test("과거 보기에서 오늘로 jumpTo 복귀가 진행 중일 때 분봉 주기를 바꾸면 새 주기가 실시간으로 열리고 jump를 요청하지 않는다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    h.controller.apply(h.view("5m"));
    h.normal.shift()!.resolve(pageOf("5m", [bar(kst("2026-11-09T14:55:00"))]));
    await flush();

    const entered = h.controller.jumpToDate("2026-11-05");
    const past5m = [bar(kst("2026-11-04T10:00:00")), bar(kst("2026-11-05T15:25:00"))];
    h.jumps.shift()!.resolve(jumpPage("5m", "2026-11-05", past5m, null));
    expect(await entered).toBe("moved");
    fakeRange = { from: 0, to: 0 };

    const exiting = h.controller.jumpTo({
      date: "2026-11-09",
      interval: barInterval(kst("2026-11-09T14:00:00"), "5m"),
    });
    expect(h.normal).toHaveLength(1);
    expect(h.normal[0]!.q.period).toBe("5m");
    expect(h.jumps).toHaveLength(0);

    h.controller.apply(h.view("1m"));
    expect(await exiting).toBe("cancelled");
    expect(h.jumps).toHaveLength(0);
    expect(h.normal.map((pending) => pending.q.period)).toEqual(["5m", "1m"]);
    h.normal[1]!.resolve(pageOf("1m", [bar(kst("2026-11-09T14:59:00"))]));
    await flush();
    expect(h.controller.jumpBadgeState()).toBeNull();
    expect(h.statuses.at(-1)?.kind).toBe("ready");
    h.controller.dispose();
  });

  test("분봉 과거 보기 returnToLive는 실시간 응답 대기 중 returningToLive를 유지하고 완료·실패 시 비운다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const liveBars = [bar(kst("2026-11-09T14:55:00"))];
    const h = createHarness();
    h.controller.apply(h.view("5m"));
    h.normal.shift()!.resolve(pageOf("5m", liveBars));
    await flush();

    const first = h.controller.jumpToDate("2026-11-05");
    h.jumps.shift()!.resolve(jumpPage("5m", "2026-11-05", [bar(kst("2026-11-05T15:25:00"))], null));
    expect(await first).toBe("moved");
    expect(h.controller.jumpBadgeState()?.returningToLive).toBe(false);

    h.controller.returnToLive();
    expect(h.controller.jumpBadgeState()).toMatchObject({ date: "2026-11-05", receiving: false, returningToLive: true });
    h.normal.shift()!.resolve(pageOf("5m", liveBars));
    await flush();
    expect(h.controller.jumpBadgeState()).toBeNull();

    const second = h.controller.jumpToDate("2026-11-06");
    h.jumps.shift()!.resolve(jumpPage("5m", "2026-11-06", [bar(kst("2026-11-06T15:25:00"))], null));
    expect(await second).toBe("moved");

    h.controller.returnToLive();
    expect(h.controller.jumpBadgeState()).toMatchObject({ date: "2026-11-06", receiving: false, returningToLive: true });
    h.normal.shift()!.reject(new Error("network"));
    await flush();
    expect(h.controller.jumpBadgeState()).toBeNull();
    h.controller.dispose();
  });

  test("일봉 시점 차단 returnToLive는 요청 없이 즉시 배지를 비운다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    h.controller.apply(h.view("D"));
    h.normal.shift()!.resolve(pageOf("D", [bar(kst("2026-11-05T00:00:00")), bar(kst("2026-11-06T00:00:00")), bar(kst("2026-11-09T00:00:00"))]));
    await flush();

    expect(await h.controller.jumpToDate("2026-11-05")).toBe("moved");
    expect(h.controller.jumpBadgeState()).toMatchObject({ date: "2026-11-05", returningToLive: false });

    h.controller.returnToLive();
    expect(h.normal).toHaveLength(0);
    expect(h.controller.jumpBadgeState()).toBeNull();
    h.controller.dispose();
  });

  test("regularHoursOnly에서 첫 페이지가 비어 onPrepended가 settleKeep을 시작해도 12페이지 한도를 모두 사용한다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T16:00:00+09:00"));
    const h = createHarness();
    const targetDate = "2026-10-15";
    const targetT = kst("2026-10-15T10:00:00");
    h.controller.apply(h.view("1m", {}, { regularHoursOnly: true }));
    h.normal.shift()!.resolve(pageOf("1m", [bar(targetT), bar(kst("2026-11-09T14:59:00"))]));
    await flush();

    fakeRange = { from: 0, to: 0 };
    h.controller.apply(h.view("3m", {}, { regularHoursOnly: true }));
    const afterHoursT = kst("2026-11-09T15:42:00");
    h.normal.shift()!.resolve(pageOf("3m", [bar(afterHoursT)], afterHoursT));
    await flush();

    expect(h.normal).toHaveLength(1);
    expect(h.normal[0]!.q).toMatchObject({ period: "3m", before: afterHoursT });
    const regularBars3m = Array.from({ length: 80 }, (_, i) => bar(kst("2026-11-09T11:00:00") + i * 180));
    let cursor = regularBars3m[0]!.t;
    h.normal.shift()!.resolve(pageOf("3m", regularBars3m, cursor));
    await flush();

    for (let i = 0; i < 12; i += 1) {
      expect(h.normal).toHaveLength(1);
      expect(h.normal[0]!.q).toMatchObject({ period: "3m", before: cursor });
      cursor -= 180;
      h.normal.shift()!.resolve(pageOf("3m", [bar(cursor)], cursor));
      await flush();
    }

    expect(h.normal).toHaveLength(0);
    expect(h.notices).toEqual([periodKeepCappedNotice(targetDate, "3m")]);
    h.controller.dispose();
  });
});
