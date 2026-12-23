// @vitest-environment happy-dom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("lightweight-charts", async (importOriginal) => {
  const { createMockLightweightCharts } = await import("../../chart/chartControllerTestHarness");
  const base = createMockLightweightCharts(await importOriginal<typeof import("lightweight-charts")>());
  return {
    ...base,
    createChart: (el: HTMLElement, options?: Parameters<typeof base.createChart>[1]) => {
      const chart = base.createChart(el, options);
      const timeScale = chart.timeScale();
      const listeners = new Set<(range: { from: number; to: number } | null) => void>();
      return {
        ...chart,
        unsubscribeCrosshairMove: () => {},
        timeScale: () => ({
          ...timeScale,
          setVisibleLogicalRange: (range: { from: number; to: number }) => {
            for (const listener of listeners) listener(range);
          },
          subscribeVisibleLogicalRangeChange: (cb: (range: { from: number; to: number } | null) => void) => {
            listeners.add(cb);
          },
          unsubscribeVisibleLogicalRangeChange: (cb: (range: { from: number; to: number } | null) => void) => {
            listeners.delete(cb);
          },
        }),
      };
    },
  };
});

import * as barsApi from "../../api/bars";
import { ApiRequestError } from "../../api/http";
import { dayBar, mockChartState, pageOf } from "../../chart/chartControllerTestHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { JournalCandleChart } from "./JournalCandleChart";
import type { JournalTrade } from "./journalTypes";

resetDomAfterEach();

const limited = () =>
  new ApiRequestError("rate_limited", "한도 초과", {
    reason: "rate_limited",
    retryAt: Math.ceil(Date.now() / 1000) + 1,
  });

const TRADE: JournalTrade = {
  id: "t1",
  code: "005930",
  name: "삼성전자",
  venue: "combined",
  entryDay: "2026-11-12",
  exitDay: "2026-11-12",
  entryMin: 600,
  exitMin: 630,
  entryOrd: 1,
  exitOrd: 2,
  swing: false,
  holdDays: 0,
  holdMin: 30,
  holdBucket: 0,
  buys: [{ side: "buy", day: "2026-11-12", minutes: 600, timeLabel: "10:00", price: 70_000, qty: 10, orderNo: "o1", fillAt: null }],
  sells: [{ side: "sell", day: "2026-11-12", minutes: 630, timeLabel: "10:30", price: 71_000, qty: 10, orderNo: "o2", fillAt: null }],
  qty: 10,
  buyAmt: 700_000,
  sellAmt: 710_000,
  fee: 0,
  tax: 0,
  cost: 0,
  gross: 10_000,
  net: 10_000,
  avgBuy: 70_000,
  avgSell: 71_000,
  mfe: 0,
  mae: 0,
  measuredExcursion: false,
  exitRet: 10_000 / 700_000,
  styleIdx: 0,
  entrySlot: 0,
  exitSlot: 0,
  fillSlots: [0],
  pairIdx: 0,
  defaultTags: [],
  defaultMemo: "",
  demoSeed: null,
};

const PAGE = pageOf("D", [dayBar("2026-11-11", 70_000), dayBar("2026-11-12", 71_000)]);

beforeEach(() => {
  mockChartState.reset();
  installDomShims();
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => Number(setTimeout(() => cb(performance.now()), 0)));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("JournalCandleChart 429 retry", () => {
  test("retries initial bars load on 429 retryAt and renders data without error", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    let calls = 0;
    vi.spyOn(barsApi, "fetchBarsPage").mockImplementation(async () => {
      calls += 1;
      if (calls === 1) throw limited();
      return PAGE;
    });

    render(
      <JournalCandleChart
        trades={[TRADE]}
        tf="D"
        today="2026-11-13"
        afterCost={false}
        highlightFill={null}
        resetTick={0}
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId("journal-chart-notice")).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_500);
    });
    expect(calls).toBe(2);
    expect(screen.getByTestId("journal-candle-chart").dataset.barCount).toBe("2");
    expect(screen.queryByTestId("journal-chart-notice")).toBeNull();
  });

  test("shows error notice after 3 consecutive 429s", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    let calls = 0;
    vi.spyOn(barsApi, "fetchBarsPage").mockImplementation(async () => {
      calls += 1;
      throw limited();
    });

    render(
      <JournalCandleChart
        trades={[TRADE]}
        tf="D"
        today="2026-11-13"
        afterCost={false}
        highlightFill={null}
        resetTick={0}
      />,
    );
    for (let i = 0; i < 3; i += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_500);
      });
    }
    expect(calls).toBe(3);
    const notice = screen.getByTestId("journal-chart-notice");
    expect(notice.dataset.kind).toBe("error");
    expect(notice.textContent).toContain("봉 데이터를 불러오지 못했습니다");
  });

  test("aborts pending retry on unmount", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    let calls = 0;
    vi.spyOn(barsApi, "fetchBarsPage").mockImplementation(async () => {
      calls += 1;
      throw limited();
    });

    const view = render(
      <JournalCandleChart
        trades={[TRADE]}
        tf="D"
        today="2026-11-13"
        afterCost={false}
        highlightFill={null}
        resetTick={0}
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    view.unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(calls).toBe(1);
  });
});
