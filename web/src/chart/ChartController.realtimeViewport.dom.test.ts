// @vitest-environment happy-dom
import { describe, expect, test, vi } from "vitest";
import { RIGHT_OFFSET } from "./initialRange";

vi.mock("lightweight-charts", async (importOriginal) => {
  const { createMockLightweightCharts } = await import("./chartControllerTestHarness");
  return createMockLightweightCharts(await importOriginal<typeof import("lightweight-charts")>());
});

import { ChartController } from "./ChartController";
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
});
