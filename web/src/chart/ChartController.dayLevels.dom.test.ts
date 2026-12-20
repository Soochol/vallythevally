// @vitest-environment happy-dom
import { describe, expect, test, vi } from "vitest";
import type { BarsQuery, JumpQuery } from "../api/bars";
import type { Bar } from "../api/generated/Bar";
import type { BarsPage } from "../api/generated/BarsPage";
import type { JumpBarsPage } from "../api/generated/JumpBarsPage";
import type { Period } from "../api/generated/Period";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { SymbolDaySummary } from "../api/generated/SymbolDaySummary";
import type { Venue } from "../api/generated/Venue";
import type { MarketSocketLike, SubEvent } from "../feed/marketSocket";
import { normalizeHex, PALETTE_HEX } from "../lib/colors";
import { shownVenue } from "../lib/venue";
import {
  createMockLightweightCharts,
  dayBar,
  flush,
  kst,
  minBar,
  mockChartState,
  pageOf,
  setupChartControllerDomTest,
  type PendingRequest,
} from "./chartControllerTestHarness";
import { DEFAULT_DAY_LEVELS, type DayLevelsSettings } from "./dayLevels";
import { DayLevelsPrimitive } from "./dayLevelsPrimitive";
import { SAVED_CHART_BASE_SETTINGS, type ChartSettings } from "./settings";
import { readThemeTokens, type ThemeTokens } from "./theme";
import type { CellView } from "./chartTypes";

vi.mock("lightweight-charts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("lightweight-charts")>();
  return createMockLightweightCharts(actual);
});

import { ChartController } from "./ChartController";

setupChartControllerDomTest();

const TODAY_NOW = kst("2026-12-19T10:30:00");

function withLevels(
  patch: Partial<Record<keyof DayLevelsSettings["lines"], Partial<DayLevelsSettings["lines"]["todayOpen"]>>>,
  extra: Partial<Pick<DayLevelsSettings, "showAxisLabels" | "fitToScale">> = {},
): DayLevelsSettings {
  const lines = { ...DEFAULT_DAY_LEVELS.lines };
  for (const key of Object.keys(patch) as (keyof DayLevelsSettings["lines"])[]) {
    if (patch[key]) lines[key] = { ...lines[key], ...patch[key] };
  }
  return { ...DEFAULT_DAY_LEVELS, ...extra, lines };
}

function makeTokens(mode: "dark" | "light"): ThemeTokens {
  return { ...readThemeTokens(), pal: PALETTE_HEX[mode] };
}

function makeHarness(nowSec = TODAY_NOW) {
  const el = document.createElement("div");
  Object.defineProperty(el, "clientWidth", { value: 800, configurable: true });
  Object.defineProperty(el, "clientHeight", { value: 400, configurable: true });
  document.body.append(el);

  const pageReqs: PendingRequest<BarsQuery, BarsPage>[] = [];
  const summaryReqs: PendingRequest<{ code: SymbolCode; venue: Venue }, SymbolDaySummary>[] = [];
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

  const nowRef = { current: nowSec };

  const controller = new ChartController(el, {
    tokens: makeTokens("dark"),
    onStatus: () => {},
    fetchPage: (q) => new Promise((resolve, reject) => { pageReqs.push({ q, resolve, reject }); }),
    fetchJump: (q) => new Promise((resolve, reject) => { jumps.push({ q, resolve, reject }); }),
    fetchDaySummary: (code, venue) => new Promise((resolve, reject) => { summaryReqs.push({ q: { code, venue }, resolve, reject }); }),
    now: () => nowRef.current,
    socket,
    indicators: () => ({ chart: 1, post: () => {}, close: () => {} }),
  });

  const view = (
    period: Period,
    overrides: Partial<CellView> = {},
    settings: Partial<ChartSettings> = {},
  ): CellView => {
    const symbol = overrides.symbol ?? "005930";
    return {
      symbol,
      venue: overrides.venue !== undefined ? overrides.venue : shownVenue(symbol, "combined", undefined),
      period,
      settings: { ...SAVED_CHART_BASE_SETTINGS, visibleBars: 15, ...settings },
      info: undefined,
      ...overrides,
    };
  };

  const dailyReqs = () => pageReqs.filter((req) => req.q.period === "D" && req.q.limit === 5);
  const emitLive = (event: SubEvent) => {
    for (const listener of subListeners) listener(event);
  };
  const primitive = () =>
    mockChartState.panePrimitives.find((p): p is DayLevelsPrimitive => p instanceof DayLevelsPrimitive)!;

  return { el, controller, pageReqs, dailyReqs, summaryReqs, jumps, nowRef, view, emitLive, primitive };
}

function makeSummary(symbol: SymbolCode, previousClose: number | null): SymbolDaySummary {
  return {
    symbol,
    venue: "combined",
    price: 72_000,
    previousClose,
    open: 71_300,
    high: 72_400,
    low: 70_800,
    volume: 100_000,
    tradeValueWon: 7_200_000_000,
    t: TODAY_NOW,
  };
}

describe("ChartController day levels integration", () => {
  test("does zero fetches when all lines are off or on daily chart", async () => {
    const h = makeHarness();
    h.controller.apply(h.view("1m"));
    await flush();
    expect(h.dailyReqs()).toHaveLength(0);
    expect(h.summaryReqs).toHaveLength(0);
    expect(h.el.dataset.dayLevels).toBeUndefined();

    const dayLevels = withLevels({ todayHigh: { on: true }, prevBase: { on: true } });
    h.controller.apply(h.view("D", {}, { dayLevels }));
    await flush();
    expect(h.dailyReqs().filter((req) => req.q.limit === 5)).toHaveLength(0);
    expect(h.summaryReqs).toHaveLength(0);
    expect(h.el.dataset.dayLevels).toBeUndefined();
    h.controller.dispose();
  });

  test("fetches daily bars and basePrice, caches across minute periods, and refetches daily on venue or regularHours change", async () => {
    const h = makeHarness();
    const dayLevels = withLevels(
      {
        todayHigh: { on: true, color: "pal-orange-base", width: 2 },
        prevHigh: { on: true, color: "pal-sky-base" },
        prevBase: { on: true, color: "pal-yellow-base" },
      },
      { showAxisLabels: true, fitToScale: true },
    );

    h.controller.apply(h.view("1m", {}, { dayLevels }));
    const daily1 = h.dailyReqs()[0]!;
    expect(daily1.q).toEqual({ symbol: "005930", venue: "combined", period: "D", limit: 5 });
    expect(h.summaryReqs).toHaveLength(1);
    expect(h.summaryReqs[0]!.q).toEqual({ code: "005930", venue: "combined" });

    daily1.resolve(pageOf("D", [dayBar("2026-12-18", 70_000)], null, dayBar("2026-12-19", 72_000)));
    h.summaryReqs[0]!.resolve(makeSummary("005930", 71_100));
    await flush();

    const lines = JSON.parse(h.el.dataset.dayLevels!);
    expect(lines.map((l: { key: string; price: number }) => [l.key, l.price])).toEqual([
      ["todayHigh", 72_500],
      ["prevHigh", 70_500],
      ["prevBase", 71_100],
    ]);
    expect(h.el.dataset.dayLevelFit).toBe("true");
    expect(h.primitive().autoscaleInfo()).toEqual({ priceRange: { minValue: 70_500, maxValue: 72_500 } });

    h.controller.apply(h.view("5m", {}, { dayLevels }));
    await flush();
    expect(h.dailyReqs()).toHaveLength(1);
    expect(h.summaryReqs).toHaveLength(1);

    h.controller.apply(h.view("5m", { venue: shownVenue("005930", "krx", undefined) }, { dayLevels }));
    await flush();
    expect(h.dailyReqs()).toHaveLength(2);
    expect(h.dailyReqs()[1]!.q).toEqual({ symbol: "005930", venue: "krx", period: "D", limit: 5 });
    expect(h.summaryReqs).toHaveLength(1);

    h.controller.apply(h.view("5m", { venue: shownVenue("005930", "combined", undefined) }, { dayLevels, regularHoursOnly: true }));
    await flush();
    expect(h.dailyReqs()).toHaveLength(3);
    expect(h.dailyReqs()[2]!.q).toEqual({ symbol: "005930", venue: "combined", period: "D", limit: 5, regularHours: true });
    expect(h.summaryReqs).toHaveLength(1);

    h.controller.dispose();
  });

  test("folds realtime intraday bar, updates palette color on theme switch, keeps custom hex fixed, and survives recreateMain", async () => {
    const h = makeHarness();
    const customHex = normalizeHex("#22AA88")!;
    const dayLevels = withLevels({
      todayHigh: { on: true, color: "pal-orange-base" },
      todayLow: { on: true, color: customHex },
    });

    h.controller.apply(h.view("1m", {}, { dayLevels }));
    const minuteReq = h.pageReqs.find((req) => req.q.period === "1m")!;
    const initialMinute: Bar = minBar("2026-12-19T10:29:00", 71_500);
    minuteReq.resolve(pageOf("1m", [initialMinute], null, null));
    h.dailyReqs()[0]!.resolve(pageOf("D", [dayBar("2026-12-18", 70_000)], null, dayBar("2026-12-19", 71_500)));
    await flush();

    h.emitLive({ type: "subscribed", sub: "s1", seq: 0, current: null });
    h.emitLive({
      type: "bar",
      sub: "s1",
      seq: 1,
      bar: { t: kst("2026-12-19T10:30:00"), o: 71_500, h: 73_200, l: 70_100, c: 73_000, v: 500 },
    });
    await flush();

    const afterLive = JSON.parse(h.el.dataset.dayLevels!);
    expect(afterLive.map((l: { key: string; price: number; color: string }) => [l.key, l.price, l.color])).toEqual([
      ["todayHigh", 73_200, PALETTE_HEX.dark["pal-orange-base"]],
      ["todayLow", 70_100, "#22AA88"],
    ]);

    h.controller.setTheme(makeTokens("light"));
    const afterTheme = JSON.parse(h.el.dataset.dayLevels!);
    expect(afterTheme.map((l: { key: string; color: string }) => [l.key, l.color])).toEqual([
      ["todayHigh", PALETTE_HEX.light["pal-orange-base"]],
      ["todayLow", "#22AA88"],
    ]);

    h.controller.apply(h.view("1m", {}, { style: "line", dayLevels }));
    expect(JSON.parse(h.el.dataset.dayLevels!)).toHaveLength(2);
    h.controller.dispose();
  });

  test("index symbol uses prevBar.c for prevBase without calling fetchDaySummary and reload refetches", async () => {
    const h = makeHarness();
    const dayLevels = withLevels({ prevBase: { on: true } });

    h.controller.apply(h.view("1m", { symbol: "IDX:001", venue: null }, { dayLevels }));
    expect(h.summaryReqs).toHaveLength(0);
    expect(h.dailyReqs()).toHaveLength(1);
    h.dailyReqs()[0]!.resolve(pageOf("D", [{ t: kst("2026-12-18T00:00:00"), o: 2490, h: 2510, l: 2480, c: 2505.25, v: 10 }], null, null, "IDX:001"));
    await flush();

    const lines = JSON.parse(h.el.dataset.dayLevels!);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ key: "prevBase", price: 2505.25, label: "기준가" });

    h.controller.reload();
    expect(h.dailyReqs()).toHaveLength(2);
    h.controller.dispose();
  });

  test("refetches fresh daily bars after toggling off and back on, after switching to daily and back, and on midnight rollover", async () => {
    const h = makeHarness();
    const dayLevels = withLevels({ todayHigh: { on: true }, prevBase: { on: true } });

    h.controller.apply(h.view("1m", {}, { dayLevels }));
    h.pageReqs.find((req) => req.q.period === "1m")!.resolve(pageOf("1m", [minBar("2026-12-19T09:30:00", 71_000)], null, null));
    h.dailyReqs()[0]!.resolve(pageOf("D", [dayBar("2026-12-18", 70_000)], null, dayBar("2026-12-19", 71_000)));
    h.summaryReqs[0]!.resolve(makeSummary("005930", 70_000));
    await flush();
    expect(JSON.parse(h.el.dataset.dayLevels!)[0].price).toBe(71_500);

    h.controller.apply(h.view("1m", {}, { dayLevels: DEFAULT_DAY_LEVELS }));
    expect(h.el.dataset.dayLevels).toBeUndefined();

    h.controller.apply(h.view("1m", {}, { dayLevels }));
    expect(h.dailyReqs()).toHaveLength(2);
    h.dailyReqs()[1]!.resolve(pageOf("D", [dayBar("2026-12-18", 70_000)], null, dayBar("2026-12-19", 75_000)));
    await flush();
    expect(JSON.parse(h.el.dataset.dayLevels!)[0].price).toBe(75_500);

    h.controller.apply(h.view("D", {}, { dayLevels }));
    h.controller.apply(h.view("1m", {}, { dayLevels }));
    expect(h.dailyReqs()).toHaveLength(3);
    h.pageReqs.filter((req) => req.q.period === "1m").at(-1)!.resolve(pageOf("1m", [minBar("2026-12-19T15:20:00", 76_000)], null, null));
    h.dailyReqs()[2]!.resolve(pageOf("D", [dayBar("2026-12-18", 70_000)], null, dayBar("2026-12-19", 76_000)));
    await flush();
    expect(JSON.parse(h.el.dataset.dayLevels!)[0].price).toBe(76_500);

    h.nowRef.current = kst("2026-12-20T09:01:00");
    h.emitLive({ type: "subscribed", sub: "s2", seq: 0, current: null });
    h.emitLive({
      type: "bar",
      sub: "s2",
      seq: 1,
      bar: { t: kst("2026-12-20T09:01:00"), o: 77_000, h: 77_400, l: 76_900, c: 77_200, v: 200 },
    });
    expect(h.dailyReqs()).toHaveLength(4);
    expect(h.summaryReqs).toHaveLength(2);
    h.controller.dispose();
  });

  test("suppresses live day levels while viewing a past jump date", async () => {
    const h = makeHarness();
    const dayLevels = withLevels({ todayHigh: { on: true }, prevHigh: { on: true } }, { fitToScale: true });

    h.controller.apply(h.view("1m", {}, { dayLevels }));
    h.pageReqs.find((req) => req.q.period === "1m")!.resolve(pageOf("1m", [minBar("2026-12-19T10:29:00", 71_500)], null, null));
    h.dailyReqs()[0]!.resolve(pageOf("D", [dayBar("2026-12-18", 70_000)], null, dayBar("2026-12-19", 71_500)));
    await flush();
    expect(h.el.dataset.dayLevels).toBeDefined();

    const jumpPromise = h.controller.jumpToDate("2026-12-10");
    expect(h.jumps).toHaveLength(1);
    h.jumps[0]!.resolve({
      symbol: "005930",
      venue: "combined",
      period: "1m",
      date: "2026-12-10",
      bars: [minBar("2026-12-10T10:00:00", 65_000)],
      nextBefore: null,
      unadjustedDays: [],
    });
    await jumpPromise;
    await flush();

    expect(h.el.dataset.dayLevels).toBeUndefined();
    expect(h.primitive().autoscaleInfo()).toBeNull();
    h.controller.dispose();
  });
});
