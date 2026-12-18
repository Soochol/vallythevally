// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";

vi.mock("lightweight-charts", async (importOriginal) => {
  const { createMockLightweightCharts } = await import("./chartControllerTestHarness");
  return createMockLightweightCharts(await importOriginal<typeof import("lightweight-charts")>());
});

import type { BarsQuery } from "../api/bars";
import type { BarsPage } from "../api/generated/BarsPage";
import { ApiRequestError } from "../api/http";
import { ChartController } from "./ChartController";
import {
  createChartControllerHarness,
  dayBar,
  kst,
  minBar,
  pageOf,
  setupChartControllerDomTest,
} from "./chartControllerTestHarness";
import { COMPARE_NOTE } from "./compare";
import type { FineBars } from "./fineBars";

setupChartControllerDomTest();

afterEach(() => {
  vi.useRealTimers();
});

const limited = () =>
  new ApiRequestError("rate_limited", "한도 초과", {
    reason: "rate_limited",
    retryAt: Math.ceil(Date.now() / 1000) + 1,
  });

const MAIN_BARS = [dayBar("2026-11-11", 70_000), dayBar("2026-11-12", 71_000), dayBar("2026-11-13", 72_000)];
const COMPARE_BARS = [dayBar("2026-11-11", 200_000), dayBar("2026-11-12", 202_000), dayBar("2026-11-13", 204_000)];
const NOW_ISO = "2026-11-13T15:00:00";
const NOW_SEC = kst(NOW_ISO);
const FINE_BARS = Array.from({ length: 10 }, (_, i) => minBar(`2026-11-13T14:${String(50 + i).padStart(2, "0")}:00`, 72_000));

function takeMatching(
  queue: { q: BarsQuery; resolve: (v: BarsPage) => void; reject: (e: unknown) => void }[],
  predicate: (q: BarsQuery) => boolean,
) {
  const index = queue.findIndex((item) => predicate(item.q));
  if (index < 0) return undefined;
  return queue.splice(index, 1)[0];
}

describe("ChartController auxiliary 429 retry", () => {
  test("CompareLayer retries on 429 retryAt, stops after 3 consecutive 429s, and aborts on dispose", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(NOW_SEC * 1000);

    const h = createChartControllerHarness(ChartController);
    h.controller.apply(h.view("D", {}, { compare: ["000660"] }));
    takeMatching(h.normal, (q) => q.symbol === "005930")?.resolve(pageOf("D", MAIN_BARS));

    const first = takeMatching(h.normal, (q) => q.symbol === "000660");
    expect(first).toBeDefined();
    first!.reject(limited());
    await vi.advanceTimersByTimeAsync(3_500);

    const second = takeMatching(h.normal, (q) => q.symbol === "000660");
    expect(second).toBeDefined();
    second!.resolve(pageOf("D", COMPARE_BARS, null, null, "000660"));
    await vi.advanceTimersByTimeAsync(0);
    expect(h.el.textContent).not.toContain(COMPARE_NOTE.failed);
    expect(takeMatching(h.normal, (q) => q.symbol === "000660")).toBeUndefined();
    h.controller.dispose();

    const failH = createChartControllerHarness(ChartController);
    failH.controller.apply(failH.view("D", {}, { compare: ["000660"] }));
    takeMatching(failH.normal, (q) => q.symbol === "005930")?.resolve(pageOf("D", MAIN_BARS));
    let failCalls = 0;
    for (let i = 0; i < 4; i += 1) {
      const req = takeMatching(failH.normal, (q) => q.symbol === "000660");
      if (req) {
        failCalls += 1;
        req.reject(limited());
      }
      await vi.advanceTimersByTimeAsync(3_500);
    }
    expect(failCalls).toBe(3);
    expect(failH.el.textContent).toContain(COMPARE_NOTE.failed);
    failH.controller.dispose();

    const abortH = createChartControllerHarness(ChartController);
    abortH.controller.apply(abortH.view("D", {}, { compare: ["000660"] }));
    takeMatching(abortH.normal, (q) => q.symbol === "005930")?.resolve(pageOf("D", MAIN_BARS));
    takeMatching(abortH.normal, (q) => q.symbol === "000660")?.reject(limited());
    await Promise.resolve();
    abortH.controller.dispose();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(takeMatching(abortH.normal, (q) => q.symbol === "000660")).toBeUndefined();
  });

  test("FineBars retries on 429 retryAt, stops after 3 consecutive 429s, and aborts on dispose", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(NOW_SEC * 1000);
    const span = { from: NOW_SEC - 10 * 60, to: NOW_SEC + 60 };

    const attachFine = (controller: ChartController): FineBars => {
      let captured: FineBars | undefined;
      controller.attach((host) => {
        captured = host.fineBars;
        return { reattach() {}, dispose() {} };
      });
      return captured!;
    };

    const h = createChartControllerHarness(ChartController);
    const fine = attachFine(h.controller);
    h.controller.apply(h.view("D"));
    takeMatching(h.normal, (q) => q.period === "D")?.resolve(pageOf("D", MAIN_BARS));
    fine.demand([span]);

    const first = takeMatching(h.normal, (q) => q.period === "1m");
    expect(first).toBeDefined();
    first!.reject(limited());
    await vi.advanceTimersByTimeAsync(3_500);

    const second = takeMatching(h.normal, (q) => q.period === "1m");
    expect(second).toBeDefined();
    second!.resolve(pageOf("1m", FINE_BARS));
    await vi.advanceTimersByTimeAsync(0);
    expect(fine.read(span).kind).toBe("ready");
    h.controller.dispose();

    const failH = createChartControllerHarness(ChartController);
    const failFine = attachFine(failH.controller);
    failH.controller.apply(failH.view("D"));
    takeMatching(failH.normal, (q) => q.period === "D")?.resolve(pageOf("D", MAIN_BARS));
    failFine.demand([span]);
    let failCalls = 0;
    for (let i = 0; i < 4; i += 1) {
      const req = takeMatching(failH.normal, (q) => q.period === "1m");
      if (req) {
        failCalls += 1;
        req.reject(limited());
      }
      await vi.advanceTimersByTimeAsync(3_500);
    }
    expect(failCalls).toBe(3);
    expect(failFine.read(span).kind).toBe("failed");
    failH.controller.dispose();

    const abortH = createChartControllerHarness(ChartController);
    const abortFine = attachFine(abortH.controller);
    abortH.controller.apply(abortH.view("D"));
    takeMatching(abortH.normal, (q) => q.period === "D")?.resolve(pageOf("D", MAIN_BARS));
    abortFine.demand([span]);
    takeMatching(abortH.normal, (q) => q.period === "1m")?.reject(limited());
    await Promise.resolve();
    abortH.controller.dispose();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(takeMatching(abortH.normal, (q) => q.period === "1m")).toBeUndefined();
  });
});
