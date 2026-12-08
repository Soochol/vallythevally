// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";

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
} from "./chartControllerTestHarness";

setupChartControllerDomTest();

const bars = (firstDay: number, count: number) =>
  Array.from({ length: count }, (_, i) => dayBar(new Date(Date.UTC(2020, 0, firstDay + i)).toISOString().slice(0, 10)));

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

  test("더 받을 과거가 없고 첫 봉이 보이면 끝을 알린다", async () => {
    const h = await opened(null);
    scrollTo(-3, 20);
    expect(lastReady(h).historyEnd).toBe("longer");
    expect(h.normal).toHaveLength(0);
    scrollTo(5, 20);
    expect(lastReady(h).historyEnd).toBeNull();
    h.controller.dispose();
  });
});
