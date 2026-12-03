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
import type { ToWorker } from "./indicators/protocol";
import { RIGHT_OFFSET } from "./initialRange";
import type { JumpBadgeState } from "./jumpBadge";
import { DEFAULT_CHART_SETTINGS, type ChartSettings } from "./settings";
import { readThemeTokens } from "./theme";
import { toChartTime } from "./time";

let fakeTimes: number[] = [];
let fakeRange: { from: number; to: number } | null = null;
let rangeListeners: (() => void)[] = [];
let mainSetDataCount = 0;
let mainUpdateCount = 0;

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
      const makeSeries = (isMain: boolean) => ({
        setData: (data: readonly { time: number }[]) => {
          if (isMain) {
            mainSetDataCount += 1;
            fakeTimes = data.map((d) => d.time);
          }
        },
        update: (bar: { time: number }) => {
          if (isMain) {
            mainUpdateCount += 1;
            if (fakeTimes.at(-1) === bar.time) return;
            fakeTimes.push(bar.time);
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

import { type CellStatus, type CellView, ChartController } from "./ChartController";

const kst = (iso: string) => Date.parse(`${iso}+09:00`) / 1000;
const dayBar = (date: string, price = 70_000): Bar => ({
  t: kst(`${date}T00:00:00`),
  o: price,
  h: price + 500,
  l: price - 500,
  c: price,
  v: 1000,
});
const minBar = (iso: string, price = 70_000): Bar => ({
  t: kst(iso),
  o: price,
  h: price + 100,
  l: price - 100,
  c: price,
  v: 100,
});

const pageOf = (period: Period, bars: Bar[], nextBefore: number | null = null, current: Bar | null = null, symbol = "005930"): BarsPage => ({
  symbol,
  venue: "combined",
  period,
  bars,
  current,
  nextBefore,
  seq: null,
});

const jumpPageOf = (period: Period, date: string, bars: Bar[], nextBefore: number | null = null): JumpBarsPage => ({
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
  const badges: (JumpBadgeState | null)[] = [];
  const workerMessages: ToWorker[] = [];
  const normal: Pending<BarsQuery, BarsPage>[] = [];
  const jumps: Pending<JumpQuery, JumpBarsPage>[] = [];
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

  const emitLive = (event: SubEvent) => {
    for (const listener of subListeners) listener(event);
  };

  return { el, controller, statuses, notices, badges, workerMessages, normal, jumps, view, emitLive };
}

beforeEach(() => {
  fakeTimes = [];
  fakeRange = null;
  rangeListeners = [];
  mainSetDataCount = 0;
  mainUpdateCount = 0;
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

describe("ChartController 일봉 시점 차단", () => {
  test("jumpToDate는 기준일 끝까지 봉을 자르고 워커 지표에 미래 봉을 넘기지 않으며 오른쪽 여백과 배지를 유지한다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    const daily = [
      dayBar("2026-11-02", 68_000),
      dayBar("2026-11-03", 69_000),
      dayBar("2026-11-04", 70_000),
      dayBar("2026-11-05", 71_000),
      dayBar("2026-11-06", 250_000),
      dayBar("2026-11-09", 500_000),
    ];
    h.controller.apply(h.view("D", {}, {
      indicators: [{ id: "ma20", spec: { kind: "ma", period: 20, method: "sma" }, panel: "price", visible: true, style: { colors: ["ind-1"], width: 1 } }],
    }));
    h.normal.shift()!.resolve(pageOf("D", daily.slice(0, -1), null, daily.at(-1)!));
    await flush();

    const outcome = await h.controller.jumpToDate("2026-11-04");
    expect(outcome).toBe("moved");
    expect(h.jumps).toHaveLength(0);
    expect(h.el.dataset.barCount).toBe("3");
    expect(h.el.dataset.lastBarT).toBe(String(kst("2026-11-04T00:00:00")));
    expect(fakeRange!.to).toBe(2 + RIGHT_OFFSET);
    expect(h.controller.jumpBadgeState()).toEqual({
      date: "2026-11-04",
      viewingDate: "2026-11-04",
      receiving: false,
      unadjustedDays: [],
      compareHidden: false,
    });

    const latestReady = h.statuses.at(-1);
    expect(latestReady?.kind).toBe("ready");
    if (latestReady?.kind === "ready") expect(latestReady.isCurrent).toBe(false);

    const lastCreate = h.workerMessages.findLast((m) => m.type === "create");
    expect(lastCreate?.type).toBe("create");
    if (lastCreate?.type === "create") {
      expect(Array.from(lastCreate.cols.t)).toEqual([
        kst("2026-11-02T00:00:00"),
        kst("2026-11-03T00:00:00"),
        kst("2026-11-04T00:00:00"),
      ]);
      expect(lastCreate.current).toBeNull();
    }
    h.controller.dispose();
  });

  test("stepJumpDate(+1)은 꼬리 갱신 경로를 타고 오늘에 닿으면 실시간으로 복귀한다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    const daily = [
      dayBar("2026-11-03", 69_000),
      dayBar("2026-11-04", 70_000),
      dayBar("2026-11-06", 72_000),
      dayBar("2026-11-09", 74_000),
    ];
    h.controller.apply(h.view("D"));
    h.normal.shift()!.resolve(pageOf("D", daily));
    await flush();

    expect(await h.controller.jumpToDate("2026-11-04")).toBe("moved");
    const setDataBefore = mainSetDataCount;
    const updateBefore = mainUpdateCount;

    expect(await h.controller.stepJumpDate(1)).toEqual({ date: "2026-11-06", outcome: "moved" });
    expect(mainSetDataCount).toBe(setDataBefore);
    expect(mainUpdateCount).toBe(updateBefore + 1);
    expect(h.el.dataset.barCount).toBe("3");
    expect(h.el.dataset.lastBarT).toBe(String(kst("2026-11-06T00:00:00")));

    expect(await h.controller.stepJumpDate(1)).toEqual({ date: "2026-11-09", outcome: "live" });
    expect(h.controller.jumpBadgeState()).toBeNull();
    expect(h.el.dataset.barCount).toBe("4");
    expect(h.el.dataset.lastBarT).toBe(String(kst("2026-11-09T00:00:00")));
    h.controller.dispose();
  });

  test("시점 차단 중 실시간 봉은 원본에만 쌓이고 실시간 복귀 시 재조회 없이 반영된다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    const daily = [
      dayBar("2026-11-04", 70_000),
      dayBar("2026-11-05", 71_000),
      dayBar("2026-11-06", 72_000),
    ];
    h.controller.apply(h.view("D"));
    h.normal.shift()!.resolve(pageOf("D", daily));
    await flush();

    expect(await h.controller.jumpToDate("2026-11-05")).toBe("moved");
    expect(h.el.dataset.barCount).toBe("2");
    const normalBefore = h.normal.length;

    h.emitLive({ type: "bar", sub: "sub-1", seq: 1, bar: dayBar("2026-11-09", 75_000) });
    await flush();
    expect(h.el.dataset.barCount).toBe("2");
    expect(h.el.dataset.lastBarT).toBe(String(kst("2026-11-05T00:00:00")));

    h.controller.returnToLive();
    expect(h.normal).toHaveLength(normalBefore);
    expect(h.controller.jumpBadgeState()).toBeNull();
    expect(h.el.dataset.barCount).toBe("4");
    expect(h.el.dataset.lastBarT).toBe(String(kst("2026-11-09T00:00:00")));
    expect(h.el.dataset.lastClose).toBe("75000");
    h.controller.dispose();
  });

  test("첫 봉에서 stepJumpDate(-1)은 과거 페이지를 받는 동안 receiving을 켜고 도착 후 이전 거래일로 자른다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    const firstT = kst("2026-11-05T00:00:00");
    const daily = [dayBar("2026-11-05"), dayBar("2026-11-06"), dayBar("2026-11-09")];
    h.controller.apply(h.view("D"));
    h.normal.shift()!.resolve(pageOf("D", daily, firstT));
    await flush();

    expect(await h.controller.jumpToDate("2026-11-05")).toBe("moved");
    expect(h.el.dataset.barCount).toBe("1");

    const stepping = h.controller.stepJumpDate(-1);
    expect(h.normal).toHaveLength(1);
    expect(h.normal[0]!.q.before).toBe(firstT);
    expect(h.controller.jumpBadgeState()?.receiving).toBe(true);

    h.normal.shift()!.resolve(pageOf("D", [dayBar("2026-11-03"), dayBar("2026-11-04")], null));
    expect(await stepping).toEqual({ date: "2026-11-04", outcome: "moved" });
    expect(h.controller.jumpBadgeState()).toMatchObject({ date: "2026-11-04", receiving: false });
    expect(h.el.dataset.barCount).toBe("2");
    expect(h.el.dataset.lastBarT).toBe(String(kst("2026-11-04T00:00:00")));
    h.controller.dispose();
  });

  test("휴장일을 고르면 previous를 반환하고 직전 거래일로 자른다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    const daily = [dayBar("2026-11-04"), dayBar("2026-11-06"), dayBar("2026-11-09")];
    h.controller.apply(h.view("D"));
    h.normal.shift()!.resolve(pageOf("D", daily));
    await flush();

    expect(await h.controller.jumpToDate("2026-11-05")).toBe("previous");
    expect(h.controller.jumpBadgeState()?.date).toBe("2026-11-04");
    expect(h.el.dataset.lastBarT).toBe(String(kst("2026-11-04T00:00:00")));
    h.controller.dispose();
  });

  test("Q1: 종목을 바꾸면 시점 차단이 해제되고 배지가 사라진다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    h.controller.apply(h.view("D"));
    h.normal.shift()!.resolve(pageOf("D", [dayBar("2026-11-04"), dayBar("2026-11-05"), dayBar("2026-11-09")]));
    await flush();

    expect(await h.controller.jumpToDate("2026-11-05")).toBe("moved");
    expect(h.controller.jumpBadgeState()?.date).toBe("2026-11-05");

    h.controller.apply(h.view("D", { symbol: "000660", venue: shownVenue("000660", "combined", undefined) }));
    expect(h.controller.jumpBadgeState()).toBeNull();
    h.normal.shift()!.resolve(pageOf("D", [dayBar("2026-11-05"), dayBar("2026-11-09")], null, null, "000660"));
    await flush();
    expect(h.controller.jumpBadgeState()).toBeNull();
    expect(h.el.dataset.lastBarT).toBe(String(kst("2026-11-09T00:00:00")));
    h.controller.dispose();
  });

  test("Q3: 일봉 시점 차단과 분봉 바로가기 모드 사이를 전환하면 keepDateOnPeriodChange가 꺼져도 기준일을 이어 간다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    const daily = [dayBar("2026-11-04"), dayBar("2026-11-05"), dayBar("2026-11-06"), dayBar("2026-11-09")];
    h.controller.apply(h.view("D", { keepDateOnPeriodChange: false }));
    h.normal.shift()!.resolve(pageOf("D", daily));
    await flush();

    expect(await h.controller.jumpToDate("2026-11-05")).toBe("moved");
    h.controller.apply(h.view("5m", { keepDateOnPeriodChange: false }));
    expect(h.jumps).toHaveLength(1);
    expect(h.jumps[0]!.q).toMatchObject({ period: "5m", date: "2026-11-05" });
    h.jumps.shift()!.resolve(jumpPageOf("5m", "2026-11-05", [minBar("2026-11-05T15:25:00")]));
    await flush();
    expect(h.controller.jumpBadgeState()?.date).toBe("2026-11-05");

    h.controller.apply(h.view("D", { keepDateOnPeriodChange: false }));
    expect(h.controller.jumpBadgeState()).toMatchObject({ date: "2026-11-05", receiving: true });
    expect(h.normal).toHaveLength(1);
    h.normal.shift()!.resolve(pageOf("D", daily));
    await flush();

    expect(h.controller.jumpBadgeState()).toEqual({
      date: "2026-11-05",
      viewingDate: "2026-11-05",
      receiving: false,
      unadjustedDays: [],
      compareHidden: false,
    });
    expect(h.el.dataset.barCount).toBe("2");
    expect(h.el.dataset.lastBarT).toBe(String(kst("2026-11-05T00:00:00")));
    h.controller.dispose();
  });

  test("Q2: 일봉 시점 차단에서 주봉으로 바꾸면 차단이 해제되고 보던 날짜로 스크롤한다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    h.controller.apply(h.view("D", { keepDateOnPeriodChange: true }));
    h.normal.shift()!.resolve(pageOf("D", [dayBar("2026-10-15"), dayBar("2026-11-05"), dayBar("2026-11-09")]));
    await flush();

    expect(await h.controller.jumpToDate("2026-10-15")).toBe("moved");
    h.controller.apply(h.view("W", { keepDateOnPeriodChange: true }));
    expect(h.controller.jumpBadgeState()).toBeNull();
    const weeks = [dayBar("2026-10-12"), dayBar("2026-10-19"), dayBar("2026-11-09")];
    h.normal.shift()!.resolve(pageOf("W", weeks));
    await flush();

    expect(h.controller.jumpBadgeState()).toBeNull();
    expect(h.el.dataset.barCount).toBe("3");
    expect(fakeTimes[Math.round(fakeRange!.to)]).toBe(toChartTime(kst("2026-10-12T00:00:00")));
    h.controller.dispose();
  });

  test("시점 차단 중 앞쪽으로 스크롤하면 viewingDate가 갱신되고 기준일은 유지된다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    h.controller.apply(h.view("D"));
    h.normal.shift()!.resolve(pageOf("D", [dayBar("2026-11-03"), dayBar("2026-11-04"), dayBar("2026-11-05"), dayBar("2026-11-09")]));
    await flush();

    expect(await h.controller.jumpToDate("2026-11-05")).toBe("moved");
    expect(h.controller.jumpBadgeState()).toMatchObject({ date: "2026-11-05", viewingDate: "2026-11-05" });

    fakeRange = { from: 0, to: 0 };
    for (const listener of rangeListeners) listener();
    expect(h.controller.jumpBadgeState()).toMatchObject({ date: "2026-11-05", viewingDate: "2026-11-03" });
    h.controller.dispose();
  });

  test("Q15: loadDailyDate는 시점 차단에 들어가지 않고 과거 일봉 페이지를 적재하며 이후 봉을 유지한다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    const recent = [dayBar("2026-11-05"), dayBar("2026-11-06"), dayBar("2026-11-09")];
    const older = [dayBar("2026-11-02"), dayBar("2026-11-03"), dayBar("2026-11-04")];
    h.controller.apply(h.view("D"));
    h.normal.shift()!.resolve(pageOf("D", recent.slice(0, -1), kst("2026-11-05T00:00:00"), recent.at(-1)!));
    await flush();

    const loading = h.controller.loadDailyDate("2026-11-03");
    expect(h.normal).toHaveLength(1);
    expect(h.normal[0]!.q).toMatchObject({ period: "D", before: kst("2026-11-05T00:00:00") });
    h.normal.shift()!.resolve(pageOf("D", older, null, null));
    expect(await loading).toBe("moved");

    expect(h.controller.jumpBadgeState()).toBeNull();
    expect(h.el.dataset.barCount).toBe("6");
    expect(h.el.dataset.lastBarT).toBe(String(kst("2026-11-09T00:00:00")));
    expect(h.controller.viewportSnapshot()?.bars.map((b) => b.t)).toEqual([
      ...older,
      ...recent,
    ].map((b) => b.t));

    expect(await h.controller.jumpToDate("2026-11-04")).toBe("moved");
    expect(h.controller.jumpBadgeState()?.date).toBe("2026-11-04");
    expect(h.el.dataset.lastBarT).toBe(String(kst("2026-11-04T00:00:00")));

    expect(await h.controller.loadDailyDate("2026-11-03")).toBe("moved");
    expect(h.controller.jumpBadgeState()).toBeNull();
    expect(h.el.dataset.barCount).toBe("6");
    expect(h.el.dataset.lastBarT).toBe(String(kst("2026-11-09T00:00:00")));

    h.controller.apply(h.view("5m"));
    expect(await h.controller.loadDailyDate("2026-11-03")).toBe("cancelled");
    h.controller.dispose();
  });
});
