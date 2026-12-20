// @vitest-environment happy-dom
import { describe, expect, test, vi } from "vitest";
import type { BarsQuery, JumpQuery } from "../api/bars";
import type { Bar } from "../api/generated/Bar";
import type { BarsPage } from "../api/generated/BarsPage";
import type { JumpBarsPage } from "../api/generated/JumpBarsPage";
import type { KstDate } from "../api/generated/KstDate";
import type { Period } from "../api/generated/Period";
import type { MarketSocketLike, SubEvent } from "../feed/marketSocket";
import { toChartTime } from "../lib/time";
import { shownVenue } from "../lib/venue";
import {
  createMockLightweightCharts,
  dayBar,
  flush,
  minBar,
  mockChartState,
  pageOf,
  setupChartControllerDomTest,
  type PendingRequest,
} from "./chartControllerTestHarness";
import { RIGHT_OFFSET } from "./initialRange";
import { MatchedDayBandPrimitive } from "./matchedDayBand";
import { addIndicator, SAVED_CHART_BASE_SETTINGS, type ChartSettings } from "./settings";
import { readThemeTokens } from "./theme";
import type { CellStatus, CellView } from "./chartTypes";
import type { JumpBadgeState } from "./jumpBadge";

vi.mock("lightweight-charts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("lightweight-charts")>();
  return createMockLightweightCharts(actual);
});

import { ChartController } from "./ChartController";

setupChartControllerDomTest();

function tradingDates(count: number, startIso = "2026-09-01"): KstDate[] {
  const out: KstDate[] = [];
  const cursor = new Date(`${startIso}T00:00:00Z`);
  while (out.length < count) {
    const dow = cursor.getUTCDay();
    if (dow !== 0 && dow !== 6) {
      const y = String(cursor.getUTCFullYear()).padStart(4, "0");
      const m = String(cursor.getUTCMonth() + 1).padStart(2, "0");
      const d = String(cursor.getUTCDate()).padStart(2, "0");
      out.push(`${y}-${m}-${d}`);
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return out;
}

function makeHarness() {
  const el = document.createElement("div");
  Object.defineProperty(el, "clientWidth", { value: 800, configurable: true });
  Object.defineProperty(el, "clientHeight", { value: 400, configurable: true });
  document.body.append(el);

  const statuses: CellStatus[] = [];
  const badges: (JumpBadgeState | null)[] = [];
  const matchedDays: (KstDate | null)[] = [];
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

  const controller = new ChartController(el, {
    tokens: readThemeTokens(),
    onStatus: (status) => { statuses.push(status); },
    onJumpBadge: (state) => { badges.push(state); },
    onMatchedDay: (day) => { matchedDays.push(day); },
    fetchPage: (q) => new Promise((resolve, reject) => { normal.push({ q, resolve, reject }); }),
    fetchJump: (q) => new Promise((resolve, reject) => { jumps.push({ q, resolve, reject }); }),
    socket,
    indicators: () => ({ chart: 1, post: () => {}, close: () => {} }),
  });

  const view = (period: Period, overrides: Partial<CellView> = {}, settings: Partial<ChartSettings> = {}): CellView => ({
    symbol: "005930",
    venue: shownVenue("005930", "combined", undefined),
    period,
    settings: { ...SAVED_CHART_BASE_SETTINGS, visibleBars: 15, ...settings },
    info: undefined,
    keepDateOnPeriodChange: true,
    ...overrides,
  });

  const emitLive = (event: SubEvent) => {
    for (const listener of subListeners) listener(event);
  };

  return { el, controller, statuses, badges, matchedDays, normal, jumps, view, emitLive };
}

describe("ChartController matched-day live focus", () => {
  test("실시간 상태를 유지하며 매칭일 + 10거래일 뒤에 rightOffset 여백을 두고 후속 봉을 잘라내지 않으며 봉 폭을 유지한다", async () => {
    const h = makeHarness();
    const dates = tradingDates(30);
    const bars: Bar[] = dates.map((d, i) => dayBar(d, 70_000 + i * 100));

    h.controller.apply(h.view("D"));
    h.normal.shift()!.resolve(pageOf("D", bars, null, bars.at(-1)!));
    await flush();

    mockChartState.range = { from: 12, to: 28 };
    await h.controller.focusMatchedDay(dates[10]!);

    expect(h.controller.matchedDay()).toBe(dates[10]);
    expect(h.matchedDays).toEqual([dates[10]]);
    expect(h.controller.jumpBadgeState()).toBeNull();
    expect(h.jumps).toHaveLength(0);
    expect(h.controller.barsView()?.bars).toHaveLength(30);
    expect(mockChartState.range).toEqual({ from: 20 + RIGHT_OFFSET - 16, to: 20 + RIGHT_OFFSET });
    expect(mockChartState.range!.to - mockChartState.range!.from).toBe(16);
    expect(h.controller.visibleLastBarTime()).toBe(bars[20 + RIGHT_OFFSET]!.t);
    expect(h.controller.visibleLastBarTime()!).toBeGreaterThan(bars[20]!.t);

    const updatedLast: Bar = { ...bars[29]!, c: 79_000, h: 79_500 };
    h.emitLive({ type: "bar", sub: "sub-1", bar: updatedLast, seq: 1 });
    expect(h.controller.barsView()?.bars.at(-1)?.c).toBe(79_000);

    await h.controller.focusMatchedDay(dates[19]!);
    expect(mockChartState.range).toEqual({ from: 29 + RIGHT_OFFSET - 16, to: 29 + RIGHT_OFFSET });
    expect(mockChartState.range!.to - mockChartState.range!.from).toBe(16);
    expect(h.controller.visibleLastBarTime()).toBe(bars[29]!.t);

    await h.controller.focusMatchedDay(dates[25]!);
    expect(mockChartState.range).toEqual({ from: 29 + RIGHT_OFFSET - 16, to: 29 + RIGHT_OFFSET });
    expect(mockChartState.range!.to - mockChartState.range!.from).toBe(16);
    expect(h.controller.visibleLastBarTime()).toBe(bars[29]!.t);

    h.controller.clearMatchedDay({ returnToLatest: true });
    expect(h.controller.matchedDay()).toBeNull();
    expect(h.matchedDays.at(-1)).toBeNull();
    expect(mockChartState.range).toEqual({ from: 29 + RIGHT_OFFSET - 16, to: 29 + RIGHT_OFFSET });
    expect(h.controller.visibleLastBarTime()).toBe(bars[29]!.t);
    expect(mockChartState.range!.to - mockChartState.range!.from).toBe(16);

    h.controller.dispose();
  });

  test("일목균형표로 오른쪽 여백이 넓어지면 매칭일 포커스도 동일한 axisSizer.rightOffset을 적용하고 봉 폭을 유지한다", async () => {
    const h = makeHarness();
    const dates = tradingDates(60);
    const bars: Bar[] = dates.map((d, i) => dayBar(d, 70_000 + i * 100));
    const ichimokuSettings = addIndicator(
      SAVED_CHART_BASE_SETTINGS,
      { kind: "ichimoku", conversion: 9, base: 26, spanB: 52, displacement: 26 },
      { colors: ["ind-1", "ind-2", "ind-3", "ind-4", "ind-5"], width: 1 },
    ).settings;

    h.controller.apply(h.view("D", {}, { indicators: ichimokuSettings.indicators, panels: ichimokuSettings.panels }));
    h.normal.shift()!.resolve(pageOf("D", bars, null, bars.at(-1)!));
    await flush();

    mockChartState.range = { from: 10, to: 30 };
    await h.controller.focusMatchedDay(dates[10]!);

    const expectedOffset = 30;
    expect(mockChartState.range).toEqual({ from: 20 + expectedOffset - 20, to: 20 + expectedOffset });
    expect(mockChartState.range!.to - mockChartState.range!.from).toBe(20);
    expect(h.controller.visibleLastBarTime()).toBe(bars[20 + expectedOffset]!.t);

    h.controller.dispose();
  });

  test("과거 보기(일봉 컷오프) 중에 매칭일 포커스를 호출하면 과거 보기를 해제하고 실시간 전체 봉으로 복귀한다", async () => {
    const h = makeHarness();
    const dates = tradingDates(30);
    const bars: Bar[] = dates.map((d, i) => dayBar(d, 70_000 + i * 100));

    h.controller.apply(h.view("D"));
    h.normal.shift()!.resolve(pageOf("D", bars, null, bars.at(-1)!));
    await flush();

    const jumpOutcome = await h.controller.jumpToDate(dates[12]!);
    expect(jumpOutcome).toBe("moved");
    expect(h.controller.jumpBadgeState()?.date).toBe(dates[12]);
    expect(h.controller.barsView()?.bars).toHaveLength(13);

    mockChartState.range = { from: 0, to: 12 };
    await h.controller.focusMatchedDay(dates[8]!);

    expect(h.controller.jumpBadgeState()).toBeNull();
    expect(h.controller.barsView()?.bars).toHaveLength(30);
    expect(mockChartState.range).toEqual({ from: 18 + RIGHT_OFFSET - 12, to: 18 + RIGHT_OFFSET });
    expect(h.controller.visibleLastBarTime()).toBe(bars[18 + RIGHT_OFFSET]!.t);
    expect(mockChartState.range!.to - mockChartState.range!.from).toBe(12);

    h.controller.dispose();
  });

  test("매칭일이 초기 페이지보다 과거이면 점프 모드에 들어가지 않고 과거 페이지를 이어받아 포커스한다", async () => {
    const h = makeHarness();
    const dates = tradingDates(40);
    const allBars: Bar[] = dates.map((d, i) => dayBar(d, 70_000 + i * 100));
    const olderBars = allBars.slice(0, 20);
    const recentBars = allBars.slice(20);

    h.controller.apply(h.view("D"));
    h.normal.shift()!.resolve(pageOf("D", recentBars, recentBars[0]!.t, recentBars.at(-1)!));
    await flush();

    mockChartState.range = { from: 6, to: 19 };
    const focusing = h.controller.focusMatchedDay(dates[10]!);
    await flush();

    expect(h.jumps).toHaveLength(0);
    expect(h.normal).toHaveLength(1);
    expect(h.normal[0]!.q.before).toBe(recentBars[0]!.t);

    h.normal.shift()!.resolve(pageOf("D", olderBars, null, null));
    await focusing;

    expect(h.controller.jumpBadgeState()).toBeNull();
    expect(h.controller.barsView()?.bars).toHaveLength(40);
    expect(mockChartState.range).toEqual({ from: 20 + RIGHT_OFFSET - 13, to: 20 + RIGHT_OFFSET });
    expect(h.controller.visibleLastBarTime()).toBe(allBars[20 + RIGHT_OFFSET]!.t);
    expect(mockChartState.range!.to - mockChartState.range!.from).toBe(13);

    h.controller.dispose();
  });

  test("종목 변경 직후 로딩 중에 매칭일 포커스를 예약하면 로드 완료 시 바로 매칭일 + 10거래일에 맞추고 이전 봉 폭을 유지한다", async () => {
    const h = makeHarness();
    const dates = tradingDates(30);
    const samsungBars = dates.map((d, i) => dayBar(d, 70_000 + i * 100));
    const hynixBars = dates.map((d, i) => dayBar(d, 200_000 + i * 500));

    h.controller.apply(h.view("D", { symbol: "005930" }));
    h.normal.shift()!.resolve(pageOf("D", samsungBars, null, samsungBars.at(-1)!, "005930"));
    await flush();

    mockChartState.range = { from: 15, to: 29 };

    h.controller.apply(h.view("D", { symbol: "000660" }));
    void h.controller.focusMatchedDay(dates[8]!);
    expect(h.controller.matchedDay()).toBe(dates[8]);

    h.normal.shift()!.resolve(pageOf("D", hynixBars, null, hynixBars.at(-1)!, "000660"));
    await flush();

    expect(mockChartState.range).toEqual({ from: 18 + RIGHT_OFFSET - 14, to: 18 + RIGHT_OFFSET });
    expect(h.controller.visibleLastBarTime()).toBe(hynixBars[18 + RIGHT_OFFSET]!.t);
    expect(mockChartState.range!.to - mockChartState.range!.from).toBe(14);

    h.controller.apply(h.view("D", { symbol: "035420" }));
    expect(h.controller.matchedDay()).toBeNull();
    expect(h.matchedDays.at(-1)).toBeNull();

    h.controller.dispose();
  });

  test("분봉에서는 매칭일 포커스가 아무 동작도 하지 않고 차트 스타일 변경 시 띠 primitive를 다시 붙인다", async () => {
    const h = makeHarness();
    const minuteBars = [minBar("2026-11-18T09:00:00"), minBar("2026-11-18T09:05:00")];
    h.controller.apply(h.view("5m"));
    h.normal.shift()!.resolve(pageOf("5m", minuteBars, null, minuteBars.at(-1)!));
    await flush();

    await h.controller.focusMatchedDay("2026-11-18");
    expect(h.controller.matchedDay()).toBeNull();
    expect(h.matchedDays).toEqual([]);

    const dates = tradingDates(20);
    const dailyBars = dates.map((d) => dayBar(d));
    h.controller.apply(h.view("D"));
    h.normal.shift()!.resolve(pageOf("D", dailyBars, null, dailyBars.at(-1)!));
    await flush();

    await h.controller.focusMatchedDay(dates[5]!);
    const beforeCount = mockChartState.panePrimitives.filter((p) => p instanceof MatchedDayBandPrimitive).length;
    expect(beforeCount).toBeGreaterThanOrEqual(1);

    h.controller.apply(h.view("D", {}, { style: "line" }));
    const afterPrimitives = mockChartState.panePrimitives.filter((p) => p instanceof MatchedDayBandPrimitive);
    expect(afterPrimitives.length).toBeGreaterThan(beforeCount);
    const band = afterPrimitives.at(-1)!;
    band.updateAllViews();
    expect(band.timeAxisViews()).toHaveLength(1);
    expect(band.timeAxisViews()[0]!.text()).toBe(dates[5]);
    expect(toChartTime(dailyBars[5]!.t)).toBeTypeOf("number");

    h.controller.dispose();
  });
});
