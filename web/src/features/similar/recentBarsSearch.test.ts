import { afterEach, describe, expect, test, vi } from "vitest";
import * as barsApi from "../../api/bars";
import { ApiRequestError } from "../../api/http";
import { windowId } from "../../layout/kinds";
import { useSelectionStore } from "../../stores/selection";
import { useSimilarStore } from "../../stores/similar";
import * as linkedSimilar from "./linkedSimilar";
import { runRecentBarsSearch } from "./recentBarsSearch";

const limited = () =>
  new ApiRequestError("rate_limited", "한도 초과", {
    reason: "rate_limited",
    retryAt: Math.ceil(Date.now() / 1000) + 1,
  });

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("runRecentBarsSearch 429 retry", () => {
  test("retries after 429 retryAt and shows toast after 3 consecutive 429s", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.spyOn(linkedSimilar, "findTargetChartForSimilar").mockReturnValue({ id: windowId("c1"), symbol: "005930" } as never);
    const searchByBars = vi.spyOn(useSimilarStore.getState(), "searchByBars").mockResolvedValue(null);
    const toast = vi.spyOn(useSelectionStore.getState(), "showToast").mockImplementation(() => {});

    const base = Math.floor(Date.parse("2026-11-16T00:00:00+09:00") / 1000);
    const bars = Array.from({ length: 5 }, (_, i) => ({ t: base + i * 86_400, o: 1, h: 1, l: 1, c: 1, v: 1 }));
    let calls = 0;
    vi.spyOn(barsApi, "fetchBarsPage").mockImplementation(async () => {
      calls += 1;
      if (calls === 1) throw limited();
      return { symbol: "005930", venue: "combined", period: "D", bars, current: null, nextBefore: null, seq: null };
    });

    const p1 = runRecentBarsSearch(windowId("s1"));
    await Promise.resolve();
    expect(toast).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(3_500);
    await p1;
    expect(calls).toBe(2);
    expect(searchByBars).toHaveBeenCalledExactlyOnceWith("s1", { code: "005930", start: "2026-11-16", end: "2026-11-20", barCount: 5 });
    expect(toast).not.toHaveBeenCalled();

    let failCalls = 0;
    vi.spyOn(barsApi, "fetchBarsPage").mockImplementation(async () => {
      failCalls += 1;
      throw limited();
    });
    const p2 = runRecentBarsSearch(windowId("s1"));
    for (let i = 0; i < 3; i += 1) await vi.advanceTimersByTimeAsync(3_500);
    await p2;
    expect(failCalls).toBe(3);
    expect(toast).toHaveBeenCalledWith("한도 초과");
  });
});
