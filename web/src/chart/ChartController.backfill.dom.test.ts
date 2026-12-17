// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";

vi.mock("lightweight-charts", async (importOriginal) => {
  const { createMockLightweightCharts } = await import("./chartControllerTestHarness");
  return createMockLightweightCharts(await importOriginal<typeof import("lightweight-charts")>());
});

import { ChartController } from "./ChartController";
import { barInterval } from "./crosshairSync";
import {
  createChartControllerHarness,
  dayBar,
  flush,
  jumpPageOf,
  kst,
  minBar,
  mockChartState,
  pageOf,
  setupChartControllerDomTest,
} from "./chartControllerTestHarness";

setupChartControllerDomTest();

const bars = (firstDay: number, count: number) =>
  Array.from({ length: count }, (_, i) => dayBar(new Date(Date.UTC(2020, 0, firstDay + i)).toISOString().slice(0, 10)));

const minutes = (count: number) =>
  Array.from({ length: count }, (_, i) => minBar(`2026-11-05T10:${String(i).padStart(2, "0")}:00`));

async function opened(nextBefore: number | null, count = 200) {
  const h = createChartControllerHarness(ChartController);
  h.controller.apply(h.view("D"));
  h.normal.shift()!.resolve(pageOf("D", bars(1000, count), nextBefore));
  await flush();
  await flush();
  return h;
}

const scrollTo = (from: number, to: number) => {
  mockChartState.range = { from, to };
  for (const listener of mockChartState.rangeListeners) listener();
};

const drag = (from: number, to: number) => {
  mockChartState.chartElement!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  scrollTo(from, to);
  window.dispatchEvent(new MouseEvent("mouseup"));
};

const lastReady = (h: ReturnType<typeof createChartControllerHarness>) => {
  const status = h.statuses.at(-1);
  if (status?.kind !== "ready") throw new Error("ready가 아닙니다");
  return status;
};

describe("ChartController 과거 채우기", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test("초기 맞춤 뒤 왼쪽이 비면 스크롤 없이 받는다", async () => {
    const h = await opened(1, 20);
    expect(h.normal.map((r) => r.q.before)).toEqual([1]);
    h.controller.dispose();
  });

  test("왼쪽 여유가 한 화면 이상이면 더 받지 않는다", async () => {
    const h = await opened(1);
    scrollTo(60, 70);
    await flush();
    expect(h.normal).toHaveLength(0);
    h.controller.dispose();
  });

  test("왼쪽이 비면 결손에 맞춘 limit으로 받고, 붙인 뒤에도 비어 있으면 이어 받는다", async () => {
    const h = await opened(1);
    scrollTo(-700, 100);
    expect(h.normal[0]!.q).toMatchObject({ before: 1, limit: 1000 });
    h.normal.shift()!.resolve(pageOf("D", bars(500, 5), 2));
    await flush();
    h.normal.shift()!.resolve(pageOf("D", bars(400, 5), 3));
    await flush();
    expect(h.normal[0]!.q).toMatchObject({ before: 3 });
    h.controller.dispose();
  });

  test("불러오는 중 표시는 250ms 뒤에만 보이고 먼저 붙인 뒤에도 남는다", async () => {
    const h = await opened(1);
    vi.useFakeTimers();
    scrollTo(-700, 100);
    await vi.advanceTimersByTimeAsync(200);
    expect(lastReady(h).olderLoading).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    expect(lastReady(h).olderLoading).toBe(true);
    h.normal.shift()!.resolve(pageOf("D", bars(500, 5), 2));
    await vi.advanceTimersByTimeAsync(500);
    expect(h.el.dataset.barCount).toBe("205");
    expect(lastReady(h).olderLoading).toBe(true);
    h.normal.shift()!.resolve(pageOf("D", bars(400, 5), null));
    await vi.advanceTimersByTimeAsync(0);
    expect(lastReady(h).olderLoading).toBe(false);
    h.controller.dispose();
  });

  test("빠르게 오면 불러오는 중을 보이지 않는다", async () => {
    const h = await opened(1);
    vi.useFakeTimers();
    scrollTo(-20, 10);
    h.normal.shift()!.resolve(pageOf("D", bars(500, 5), null));
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.statuses.some((s) => s.kind === "ready" && s.olderLoading)).toBe(false);
    h.controller.dispose();
  });

  test("같은 커서로 빈 쪽이 오면 스크롤을 거듭해도 다시 묻지 않는다", async () => {
    const h = await opened(1);
    let requests = 0;
    for (let i = 0; i < 5; i++) {
      scrollTo(-20 - i, 10);
      const pending = h.normal.shift();
      if (pending) {
        requests++;
        pending.resolve(pageOf("D", [], 1));
      }
      await flush();
    }
    expect(requests).toBe(1);
    drag(-40, 10);
    expect(lastReady(h).historyEnd).toBe("longer");
    expect(h.normal).toHaveLength(0);
    h.controller.dispose();
  });

  test("끝 안내는 열자마자 뜨지 않고 사용자가 과거 쪽으로 끌었을 때만 뜬다", async () => {
    const h = await opened(null, 5);
    expect(mockChartState.range!.from).toBeLessThan(0.5);
    expect(lastReady(h).historyEnd).toBeNull();
    scrollTo(-8, 5);
    expect(lastReady(h).historyEnd).toBeNull();
    drag(-12, 5);
    expect(lastReady(h).historyEnd).toBe("longer");
    expect(h.normal).toHaveLength(0);
    drag(2, 20);
    expect(lastReady(h).historyEnd).toBeNull();
    h.controller.dispose();
  });

  test("끌어서 새 봉이 붙었으면 다시 끌어 끝에 닿을 때 알린다", async () => {
    const h = await opened(1);
    drag(-20, 10);
    h.normal.shift()!.resolve(pageOf("D", bars(500, 5), null));
    await flush();
    expect(h.el.dataset.barCount).toBe("205");
    expect(lastReady(h).historyEnd).toBeNull();
    drag(-30, 10);
    expect(lastReady(h).historyEnd).toBe("longer");
    h.controller.dispose();
  });

  test("봉 설정을 다시 거른 뒤에도 왼쪽이 비면 스크롤 없이 받는다", async () => {
    const h = createChartControllerHarness(ChartController);
    h.controller.apply(h.view("1m"));
    h.normal.shift()!.resolve(pageOf("1m", minutes(20), 1));
    await flush();
    await flush();
    const seekingPage = { ...pageOf("1m", [], 1), seeking: true };
    h.normal.shift()!.resolve(seekingPage);
    await flush();
    await flush();
    expect(h.normal).toHaveLength(0);
    h.controller.apply(h.view("1m", {}, { regularHoursOnly: true }));
    expect(h.normal.map((r) => ({ before: r.q.before, regularHours: r.q.regularHours }))).toEqual([{ before: undefined, regularHours: true }]);
    h.normal.shift()!.resolve(pageOf("1m", minutes(20), 1));
    await flush();
    await flush();
    expect(h.normal.map((r) => r.q.before)).toEqual([1]);
    h.controller.dispose();
  });

  test("날짜로 이동해 새 봉 열을 연 뒤에도 왼쪽이 비면 받는다", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-09T15:00:00+09:00"));
    const h = createChartControllerHarness(ChartController);
    h.controller.apply(h.view("1m"));
    h.normal.shift()!.resolve(pageOf("1m", [minBar("2026-11-09T14:58:00")]));
    await flush();
    const moved = h.controller.jumpTo({ date: "2026-11-05", interval: barInterval(kst("2026-11-05T09:30:00"), "1m") });
    h.jumps.shift()!.resolve(jumpPageOf("1m", "2026-11-05", [minBar("2026-11-05T09:30:00")], 7));
    expect(await moved).toBe("moved");
    await flush();
    await flush();
    expect(h.jumps.map((r) => r.q.before)).toEqual([7]);
    h.controller.dispose();
  });

  test("붙인 봉이 걸러져 화면이 그대로여도 이어 받는다", async () => {
    const h = createChartControllerHarness(ChartController);
    h.controller.apply(h.view("1m", {}, { regularHoursOnly: true }));
    h.normal.shift()!.resolve(pageOf("1m", minutes(20), kst("2026-11-05T10:00:00")));
    await flush();
    await flush();
    const afterHours = Array.from({ length: 60 }, (_, i) => minBar(`2026-11-04T18:${String(i).padStart(2, "0")}:00`));
    h.normal.shift()!.resolve(pageOf("1m", afterHours, 8));
    await flush();
    await flush();
    expect(h.el.dataset.barCount).toBe("20");
    expect(h.normal.map((r) => r.q.before)).toEqual([8]);
    h.controller.dispose();
  });

  test("닫은 차트는 예약해 둔 채우기를 하지 않는다", async () => {
    const h = createChartControllerHarness(ChartController);
    h.controller.apply(h.view("D"));
    h.normal.shift()!.resolve(pageOf("D", bars(1000, 20), 1));
    await Promise.resolve();
    h.controller.dispose();
    await flush();
    await flush();
    expect(h.normal).toHaveLength(0);
  });

  test("미래 쪽으로 끌면 끝 안내를 띄우지 않는다", async () => {
    const h = await opened(null, 5);
    drag(mockChartState.range!.from + 0.4, 20);
    expect(lastReady(h).historyEnd).toBeNull();
    h.controller.dispose();
  });
});
