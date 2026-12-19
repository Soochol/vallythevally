// @vitest-environment happy-dom
import { describe, expect, test, vi } from "vitest";
import { RIGHT_OFFSET } from "./initialRange";

vi.mock("lightweight-charts", async (importOriginal) => {
  const { createMockLightweightCharts } = await import("./chartControllerTestHarness");
  return createMockLightweightCharts(await importOriginal<typeof import("lightweight-charts")>());
});

import { ChartController } from "./ChartController";
import { useServerCalendarStore } from "../api/serverMode";
import {
  createChartControllerHarness,
  dayBar,
  flush,
  mockChartState,
  pageOf,
  setupChartControllerDomTest,
  type MockLogicalRange,
} from "./chartControllerTestHarness";

const createHarness = () => createChartControllerHarness(ChartController);

setupChartControllerDomTest();

describe("ChartController 첫 현재 봉·확정 봉 뷰포트 알림", () => {
  test("빈 차트가 첫 현재 봉을 받으면 초기 범위 적용과 ready 전환 뒤에 뷰포트 구독자를 깨운다", async () => {
    const h = createHarness();
    h.controller.apply(h.view("D"));
    h.normal.shift()!.resolve(pageOf("D", []));
    await flush();

    expect(h.controller.viewportSnapshot()?.ready).toBe(false);
    expect(mockChartState.range).toBeNull();

    const observed: { ready: boolean; barCount: number; range: MockLogicalRange | null }[] = [];
    let pendingFocusWoke = false;
    h.controller.subscribeViewport(() => {
      const snap = h.controller.viewportSnapshot();
      if (!snap) return;
      observed.push({ ready: snap.ready, barCount: snap.bars.length, range: mockChartState.range ? { ...mockChartState.range } : null });
      if (!pendingFocusWoke && snap.ready && snap.bars.length > 0 && mockChartState.range !== null) {
        pendingFocusWoke = true;
        h.controller.focusVisibleRange(0, 5);
      }
    });

    const firstBar = dayBar("2026-11-10", 70_000);
    h.emitLive({ type: "bar", sub: "sub-1", seq: 1, bar: firstBar });
    await flush();

    expect(pendingFocusWoke).toBe(true);
    expect(observed).toEqual([
      { ready: false, barCount: 1, range: null },
      { ready: true, barCount: 1, range: { from: expect.any(Number), to: RIGHT_OFFSET } },
      { ready: true, barCount: 1, range: { from: 0, to: 5 } },
      { ready: true, barCount: 1, range: { from: 0, to: 5 } },
    ]);
    expect(mockChartState.range).toEqual({ from: 0, to: 5 });

    observed.length = 0;
    h.emitLive({ type: "bar", sub: "sub-1", seq: 2, bar: { ...firstBar, c: 70_400, h: 70_600 } });
    await flush();
    expect(observed).toEqual([]);

    h.emitLive({ type: "confirmed", sub: "sub-1", seq: 3, bar: { ...firstBar, c: 70_500, h: 70_600 } });
    await flush();
    expect(observed).toEqual([]);

    h.emitLive({ type: "bar", sub: "sub-1", seq: 4, bar: dayBar("2026-11-11", 71_000) });
    await flush();
    expect(observed).toEqual([
      { ready: true, barCount: 2, range: { from: 0, to: 5 } },
    ]);

    h.controller.dispose();
  });

  test("빈 차트가 첫 확정 봉을 받아도 초기 범위 적용과 ready 전환 뒤에 뷰포트 구독자를 깨운다", async () => {
    const h = createHarness();
    h.controller.apply(h.view("D"));
    h.normal.shift()!.resolve(pageOf("D", []));
    await flush();

    const observed: { ready: boolean; barCount: number; range: MockLogicalRange | null }[] = [];
    h.controller.subscribeViewport(() => {
      const snap = h.controller.viewportSnapshot();
      if (!snap) return;
      observed.push({ ready: snap.ready, barCount: snap.bars.length, range: mockChartState.range ? { ...mockChartState.range } : null });
    });

    h.emitLive({ type: "confirmed", sub: "sub-1", seq: 1, bar: dayBar("2026-11-10", 70_000) });
    await flush();

    expect(observed).toEqual([
      { ready: false, barCount: 1, range: null },
      { ready: true, barCount: 1, range: { from: expect.any(Number), to: RIGHT_OFFSET } },
    ]);

    h.controller.dispose();
  });

  test("주봉에서 일봉으로 날짜 유지 전환 중 settleKeep 대기 상태에서 같은 봉 현재 봉 틱이 와도 범위 없는 ready 알림으로 PendingFocus를 깨우지 않는다", async () => {
    const h = createHarness();
    const weeks = [
      dayBar("2026-10-05", 68_000),
      dayBar("2026-11-02", 69_000),
      dayBar("2026-11-09", 70_000),
    ];
    h.controller.apply(h.view("W"));
    h.normal.shift()!.resolve(pageOf("W", weeks));
    await flush();

    mockChartState.range = { from: 0, to: 0 };
    h.controller.apply(h.view("D"));
    const recentDays = [
      dayBar("2026-11-05", 69_500),
      dayBar("2026-11-09", 70_000),
    ];
    h.normal.shift()!.resolve(pageOf("D", recentDays, recentDays[0]!.t));
    await flush();

    expect(h.controller.viewportSnapshot()?.ready).toBe(false);
    expect(mockChartState.range).toBeNull();
    expect(h.normal).toHaveLength(1);

    const observed: { ready: boolean; barCount: number; range: MockLogicalRange | null }[] = [];
    let pendingFocusWoke = false;
    h.controller.subscribeViewport(() => {
      const snap = h.controller.viewportSnapshot();
      if (!snap) return;
      observed.push({ ready: snap.ready, barCount: snap.bars.length, range: mockChartState.range ? { ...mockChartState.range } : null });
      if (snap.ready && snap.bars.length > 0) {
        pendingFocusWoke = true;
      }
    });

    const lastDay = recentDays[recentDays.length - 1]!;
    h.emitLive({ type: "bar", sub: "sub-1", seq: 1, bar: { ...lastDay, c: 70_400, h: 70_600 } });
    await flush();

    expect(observed).toEqual([]);
    expect(pendingFocusWoke).toBe(false);

    h.controller.dispose();
  });

  test("실시간 틱이 이어질 때 차트와 지표 층이 전체 봉 배열을 복사·재필터링하지 않는다", async () => {
    const h = createHarness();
    const day0 = Date.UTC(2026, 10, 4, 0, 0) / 1000;
    const bars = Array.from({ length: 1_000 }, (_, i) => {
      const day = Math.floor(i / 360);
      const min = i % 360;
      return {
        t: day0 + day * 86_400 + min * 60,
        o: 70_000,
        h: 70_200,
        l: 69_900,
        c: 70_100 + i,
        v: 10,
      };
    });
    const curT = day0 + 2 * 86_400 + 300 * 60;
    h.controller.apply(h.view("1m", {}, { regularHoursOnly: true }));
    h.normal.shift()!.resolve(pageOf("1m", bars, null));
    await flush();

    let fullConcatCalls = 0;
    let fullFilterCalls = 0;
    let fullSliceCalls = 0;
    const origConcat = Array.prototype.concat;
    const origFilter = Array.prototype.filter;
    const origSlice = Array.prototype.slice;
    const concatSpy = vi.spyOn(Array.prototype, "concat").mockImplementation(function (this: unknown[], ...args: unknown[]) {
      if (Array.isArray(this) && this.length >= 1_000) fullConcatCalls++;
      return (origConcat as (...a: unknown[]) => unknown[]).apply(this, args);
    });
    const filterSpy = vi.spyOn(Array.prototype, "filter").mockImplementation(function (this: unknown[], ...args: unknown[]) {
      if (Array.isArray(this) && this.length >= 1_000) fullFilterCalls++;
      return (origFilter as (...a: unknown[]) => unknown[]).apply(this, args);
    });
    const sliceSpy = vi.spyOn(Array.prototype, "slice").mockImplementation(function (this: unknown[], ...args: unknown[]) {
      if (Array.isArray(this) && this.length >= 1_000) fullSliceCalls++;
      return (origSlice as (...a: unknown[]) => unknown[]).apply(this, args);
    });

    try {
      for (let i = 1; i <= 180; i++) {
        h.emitLive({
          type: "bar",
          sub: "sub-1",
          seq: i,
          bar: { t: curT, o: 71_000, h: 71_000 + i, l: 70_900, c: 71_000 + i, v: i },
        });
      }
      await flush();
      expect(h.controller.viewportSnapshot()?.bars.at(-1)?.c).toBe(71_180);
      expect({ fullConcatCalls, fullFilterCalls, fullSliceCalls }).toEqual({
        fullConcatCalls: 0,
        fullFilterCalls: 0,
        fullSliceCalls: 0,
      });

      h.emitLive({
        type: "confirmed",
        sub: "sub-1",
        seq: 181,
        bar: { t: curT, o: 71_000, h: 71_250, l: 70_900, c: 71_200, v: 200 },
      });
      await flush();
      h.emitLive({
        type: "bar",
        sub: "sub-1",
        seq: 182,
        bar: { t: curT + 60, o: 71_200, h: 71_300, l: 71_150, c: 71_280, v: 5 },
      });
      await flush();
      expect(h.controller.viewportSnapshot()?.bars.length).toBe(1_002);
      expect(h.controller.viewportSnapshot()?.bars.at(-1)?.c).toBe(71_280);
    } finally {
      concatSpy.mockRestore();
      filterSpy.mockRestore();
      sliceSpy.mockRestore();
      h.controller.dispose();
    }
  });

  test("실시간 분봉 liveExtend 정착 중 실시간 봉이 와도 완료 전 ready를 방출하지 않고 최신 봉에만 반영한다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createHarness();
    const t = (iso: string) => Date.parse(`${iso}+09:00`) / 1000;
    const candle = (time: number, close = 70_000) => ({ t: time, o: close, h: close + 100, l: close - 100, c: close, v: 10 });
    h.controller.apply(h.view("1m", { keepDateOnPeriodChange: true }));
    h.normal.shift()!.resolve(pageOf("1m", [candle(t("2026-11-06T14:00:00")), candle(t("2026-11-09T14:59:00"))]));
    await flush();

    mockChartState.range = { from: 0, to: 0 };
    h.controller.apply(h.view("3m", { keepDateOnPeriodChange: true }));
    const todayStart = t("2026-11-09T09:00:00");
    const todayEnd = t("2026-11-09T14:57:00");
    h.normal.shift()!.resolve(pageOf("3m", [candle(todayStart), candle(todayEnd, 70_000)], todayStart));
    await flush();

    expect(h.statuses.at(-1)?.kind).toBe("loading");
    expect(h.normal).toHaveLength(1);
    const statusCountDuringSettle = h.statuses.length;

    const updatedBar = candle(todayEnd, 71_500);
    h.emitLive({ type: "bar", sub: "sub-1", seq: 1, bar: updatedBar });
    await flush();

    expect(h.statuses.slice(statusCountDuringSettle).some((status) => status.kind === "ready")).toBe(false);
    expect(h.controller.viewportSnapshot()?.ready).toBe(false);

    h.normal.shift()!.resolve(pageOf("3m", [candle(t("2026-11-06T14:00:00"))], null));
    await flush();

    expect(h.statuses.at(-1)).toMatchObject({ kind: "ready", latest: { t: todayEnd, c: 71_500 } });
    expect(h.controller.viewportSnapshot()?.ready).toBe(true);
    h.controller.dispose();
  });

  test("개장 지연일 정규장 필터는 10:00~16:30 봉과 실시간 봉을 통과시키고 09:00~09:59·16:31을 제외하며 tradingHours 갱신 시 다시 거른다", async () => {
    const t = (clock: string) => Date.parse(`2026-11-19T${clock}+09:00`) / 1000;
    const candle = (clock: string, close: number) => ({ t: t(clock), o: close, h: close, l: close, c: close, v: 10 });
    const csatHours = { openMinute: 600, closeMinute: 990 };
    const h = createHarness();
    try {
      h.controller.apply(h.view("1m", {}, { regularHoursOnly: true }));
      h.normal.shift()!.resolve(
        pageOf("1m", [candle("09:30:00", 70_000), candle("10:00:00", 71_000), candle("16:29:00", 72_000)]),
      );
      await flush();

      expect(h.controller.barsView()?.bars.map((b) => b.t)).toEqual([t("09:30:00"), t("10:00:00")]);

      useServerCalendarStore.setState({ closedDays: [], openOverrides: [], tradingHours: { "20261119": csatHours } });
      expect(h.controller.barsView()?.bars.map((b) => b.t)).toEqual([t("10:00:00"), t("16:29:00")]);

      h.emitLive({ type: "bar", sub: "sub-1", seq: 1, bar: candle("16:30:00", 73_000) });
      expect(h.controller.barsView()?.bars.map((b) => b.t)).toEqual([t("10:00:00"), t("16:29:00"), t("16:30:00")]);

      h.emitLive({ type: "bar", sub: "sub-1", seq: 2, bar: candle("16:31:00", 74_000) });
      expect(h.controller.barsView()?.bars.map((b) => b.t)).toEqual([t("10:00:00"), t("16:29:00"), t("16:30:00")]);
    } finally {
      useServerCalendarStore.setState({ closedDays: [], openOverrides: [], tradingHours: {} });
      h.controller.dispose();
    }
  });

  test("개장 지연일 tradingHours 도착으로 기존 09시대 봉이 모두 걸러지면 ready를 비우고 과거 봉을 이어 받는다", async () => {
    const t = (iso: string) => Date.parse(`${iso}+09:00`) / 1000;
    const candle = (iso: string, close: number) => ({ t: t(iso), o: close, h: close, l: close, c: close, v: 10 });
    const h = createHarness();
    try {
      h.controller.apply(h.view("1m", {}, { regularHoursOnly: true }));
      const morningBar = candle("2026-11-19T09:20:00", 70_000);
      h.normal.shift()!.resolve(pageOf("1m", [morningBar], morningBar.t));
      await flush();

      expect(h.controller.viewportSnapshot()?.ready).toBe(true);
      expect(h.controller.barsView()?.bars.map((b) => b.t)).toEqual([morningBar.t]);

      useServerCalendarStore.setState({
        closedDays: [],
        openOverrides: [],
        tradingHours: { "20261119": { openMinute: 600, closeMinute: 990 } },
      });

      expect(h.controller.viewportSnapshot()?.ready).toBe(false);
      expect(h.statuses.at(-1)?.kind).toBe("loading");
      expect(h.normal).toHaveLength(1);

      const prevDayBar = candle("2026-11-18T15:30:00", 69_500);
      h.normal.shift()!.resolve(pageOf("1m", [prevDayBar], null));
      await flush();

      expect(h.controller.viewportSnapshot()?.ready).toBe(true);
      expect(h.controller.barsView()?.bars.map((b) => b.t)).toEqual([prevDayBar.t]);
    } finally {
      useServerCalendarStore.setState({ closedDays: [], openOverrides: [], tradingHours: {} });
      h.controller.dispose();
    }
  });
});
