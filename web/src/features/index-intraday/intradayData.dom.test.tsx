// @vitest-environment happy-dom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Bar } from "../../api/generated/Bar";
import type { BarsPage } from "../../api/generated/BarsPage";
import type { IndexRange } from "../../api/generated/IndexRange";
import type { IndexSeries } from "../../api/generated/IndexSeries";
import type { Quote } from "../../api/generated/Quote";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { ApiRequestError } from "../../api/http";
import { quoteBook } from "../../stores/realtime";
import { WindowVisibleProvider } from "../workspace/windowVisibility";
import { type IntradayFeedResult, useIntradaySeries } from "./intradayData";

const fetchBarsPageMock = vi.fn();

vi.mock("../../api/bars", () => ({
  fetchBarsPage: (...args: unknown[]) => fetchBarsPageMock(...args),
}));

const kstSec = (iso: string): number => Math.floor(Date.parse(`${iso}+09:00`) / 1000);

const bar = (iso: string, c: number): Bar => ({ t: kstSec(iso), o: c, h: c, l: c, c, v: 100 });

function makePage(symbol: SymbolCode, period: BarsPage["period"], bars: Bar[]): BarsPage {
  return { symbol, venue: null, period, bars, current: null, nextBefore: null, seq: null };
}

function defaultBarsHandler(params: { symbol: SymbolCode; period: "1m" | "D" }): Promise<BarsPage> {
  if (params.period === "1m") {
    return Promise.resolve(makePage(params.symbol, "1m", [bar("2026-12-04T09:00:00", 2650), bar("2026-12-04T10:00:00", 2660)]));
  }
  return Promise.resolve(makePage(params.symbol, "D", [bar("2026-12-03T00:00:00", 2650)]));
}

const DEFAULT_SELECTED: readonly IndexSeries[] = ["kospi", "kosdaq"];

function Harness({
  selected,
  onResult,
}: {
  readonly selected: readonly IndexSeries[];
  readonly onResult: (result: IntradayFeedResult) => void;
}) {
  const result = useIntradaySeries(selected);
  onResult(result);
  return null;
}

describe("useIntradaySeries", () => {
  beforeEach(() => {
    fetchBarsPageMock.mockReset();
    fetchBarsPageMock.mockImplementation(defaultBarsHandler);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  test("창이 숨김 상태면 lease·bars 요청·rAF를 시작하지 않고 보이면 정상 복귀한다", async () => {
    const releaseMock = vi.fn();
    const leaseSpy = vi.spyOn(quoteBook, "lease").mockReturnValue(releaseMock);
    const subscribeSpy = vi.spyOn(quoteBook, "subscribe").mockReturnValue(() => {});
    const rafSpy = vi.spyOn(window, "requestAnimationFrame");
    const cancelRafSpy = vi.spyOn(window, "cancelAnimationFrame");

    const latest: { current: IntradayFeedResult | null } = { current: null };
    const { rerender } = render(
      <WindowVisibleProvider value={false}>
        <Harness selected={DEFAULT_SELECTED} onResult={(r) => { latest.current = r; }} />
      </WindowVisibleProvider>,
    );

    expect(leaseSpy).not.toHaveBeenCalled();
    expect(subscribeSpy).not.toHaveBeenCalled();
    expect(fetchBarsPageMock).not.toHaveBeenCalled();
    expect(rafSpy).not.toHaveBeenCalled();

    let pendingRaf: FrameRequestCallback | null = null;
    rafSpy.mockImplementation((cb: FrameRequestCallback) => {
      pendingRaf = cb;
      return 77;
    });

    await act(async () => {
      rerender(
        <WindowVisibleProvider value={true}>
          <Harness selected={DEFAULT_SELECTED} onResult={(r) => { latest.current = r; }} />
        </WindowVisibleProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(leaseSpy).toHaveBeenCalledTimes(1);
    expect(leaseSpy).toHaveBeenCalledWith(["IDX:001", "IDX:101"]);
    expect(fetchBarsPageMock).toHaveBeenCalledTimes(4);
    expect(latest.current?.series.kospi?.data?.points).toHaveLength(2);

    const listener = subscribeSpy.mock.calls.find(([sym]) => sym === "IDX:001")?.[1];
    expect(listener).toBeDefined();
    vi.spyOn(quoteBook, "get").mockReturnValue({
      quote: {
        symbol: "IDX:001",
        price: 2670,
        change: 20,
        changeRate: 0.75,
        volume: 1000,
        t: kstSec("2026-12-04T10:01:10"),
        source: "realtime",
        venue: null,
      },
      limited: false,
      stale: false,
    });
    act(() => {
      listener?.();
    });
    expect(pendingRaf).not.toBeNull();

    act(() => {
      rerender(
        <WindowVisibleProvider value={false}>
          <Harness selected={DEFAULT_SELECTED} onResult={(r) => { latest.current = r; }} />
        </WindowVisibleProvider>,
      );
    });

    expect(releaseMock).toHaveBeenCalledTimes(1);
    expect(cancelRafSpy).toHaveBeenCalledWith(77);

    const barsBeforeReturn = fetchBarsPageMock.mock.calls.length;
    await act(async () => {
      rerender(
        <WindowVisibleProvider value={true}>
          <Harness selected={DEFAULT_SELECTED} onResult={(r) => { latest.current = r; }} />
        </WindowVisibleProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(leaseSpy).toHaveBeenCalledTimes(2);
    expect(fetchBarsPageMock.mock.calls.length).toBeGreaterThan(barsBeforeReturn);
  });

  test("장중 여러 분에 걸쳐 실시간 시세가 들어오면 중간 분 포인트가 모두 보존된다", async () => {
    const listeners = new Map<SymbolCode, Set<() => void>>();
    const currentQuotes = new Map<SymbolCode, Quote>();

    vi.spyOn(quoteBook, "lease").mockReturnValue(() => {});
    vi.spyOn(quoteBook, "subscribe").mockImplementation((sym, fn) => {
      const set = listeners.get(sym) ?? new Set<() => void>();
      set.add(fn);
      listeners.set(sym, set);
      return () => {
        set.delete(fn);
      };
    });
    vi.spyOn(quoteBook, "get").mockImplementation((sym) => ({
      quote: currentQuotes.get(sym),
      limited: false,
      stale: false,
    }));

    const rafQueue: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    const pushQuote = (iso: string, price: number) => {
      const q: Quote = {
        symbol: "IDX:001",
        price,
        change: price - 2650,
        changeRate: ((price - 2650) / 2650) * 100,
        volume: 1000,
        t: kstSec(iso),
        source: "realtime",
        venue: null,
      };
      currentQuotes.set("IDX:001", q);
      for (const fn of listeners.get("IDX:001") ?? []) fn();
    };

    const flushRaf = () => {
      const batch = rafQueue.splice(0, rafQueue.length);
      for (const cb of batch) cb(performance.now());
    };

    const onlyKospi: readonly IndexSeries[] = ["kospi"];
    const latest: { current: IntradayFeedResult | null } = { current: null };
    await act(async () => {
      render(
        <WindowVisibleProvider value={true}>
          <Harness selected={onlyKospi} onResult={(r) => { latest.current = r; }} />
        </WindowVisibleProvider>,
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    act(() => {
      pushQuote("2026-12-04T10:01:10", 2665);
      pushQuote("2026-12-04T10:01:50", 2668);
      flushRaf();
    });

    act(() => {
      pushQuote("2026-12-04T10:02:15", 2680);
      pushQuote("2026-12-04T10:03:20", 2655);
      flushRaf();
    });

    act(() => {
      pushQuote("2026-12-04T11:30:00", 2672);
      flushRaf();
    });

    const points = latest.current?.series.kospi?.data?.points ?? [];
    expect(points.map((pt) => ({ minute: pt.minute, close: pt.close }))).toEqual([
      { minute: 9 * 60, close: 2650 },
      { minute: 10 * 60, close: 2660 },
      { minute: 10 * 60 + 1, close: 2668 },
      { minute: 10 * 60 + 2, close: 2680 },
      { minute: 10 * 60 + 3, close: 2655 },
      { minute: 11 * 60 + 30, close: 2672 },
    ]);
  });
  test("요청 한도 거절은 오류 판 없이 서버가 준 시각 뒤에 다시 받는다", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.spyOn(quoteBook, "lease").mockReturnValue(() => {});
    vi.spyOn(quoteBook, "subscribe").mockReturnValue(() => {});
    const limited = () => new ApiRequestError("internal", "요청이 너무 잦습니다. 잠시 뒤 다시 시도해 주세요.", { reason: "rate_limited", retryAt: Math.ceil(Date.now() / 1000) + 1 });
    let refusals = 1;
    fetchBarsPageMock.mockImplementation((params: { symbol: SymbolCode; period: "1m" | "D" }) => {
      if (params.period === "1m" && refusals > 0) {
        refusals -= 1;
        return Promise.reject(limited());
      }
      return defaultBarsHandler(params);
    });

    const latest: { current: IntradayFeedResult | null } = { current: null };
    try {
      await act(async () => {
        render(
          <WindowVisibleProvider value={true}>
            <Harness selected={["kospi"]} onResult={(r) => { latest.current = r; }} />
          </WindowVisibleProvider>,
        );
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(latest.current?.series.kospi?.error).toBeNull();
      expect(latest.current?.series.kospi?.loading).toBe(true);
      expect(latest.current?.allFailed).toBe(false);
      expect(fetchBarsPageMock).toHaveBeenCalledTimes(2);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_000);
      });

      expect(fetchBarsPageMock).toHaveBeenCalledTimes(4);
      expect(latest.current?.series.kospi?.error).toBeNull();
      expect(latest.current?.series.kospi?.data?.points).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  test("요청 한도 거절이 자동 재시도 횟수를 넘으면 오류를 보인다", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.spyOn(quoteBook, "lease").mockReturnValue(() => {});
    vi.spyOn(quoteBook, "subscribe").mockReturnValue(() => {});
    fetchBarsPageMock.mockImplementation(() =>
      Promise.reject(new ApiRequestError("internal", "요청이 너무 잦습니다. 잠시 뒤 다시 시도해 주세요.", { reason: "rate_limited", retryAt: Math.ceil(Date.now() / 1000) + 1 })),
    );

    const latest: { current: IntradayFeedResult | null } = { current: null };
    try {
      await act(async () => {
        render(
          <WindowVisibleProvider value={true}>
            <Harness selected={["kospi"]} onResult={(r) => { latest.current = r; }} />
          </WindowVisibleProvider>,
        );
        await Promise.resolve();
        await Promise.resolve();
      });
      for (let round = 0; round < 3; round += 1) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(3_000);
        });
      }

      expect(fetchBarsPageMock).toHaveBeenCalledTimes(6);
      expect(latest.current?.series.kospi?.error).toBe("요청이 너무 잦습니다. 잠시 뒤 다시 시도해 주세요.");
      expect(latest.current?.allFailed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  test("종목은 KRX 정규장 봉으로 받고 장 시간 밖의 시세는 선에 넣지 않으며 기간을 바꾸면 5분봉을 받는다", async () => {
    vi.spyOn(quoteBook, "lease").mockReturnValue(() => {});
    vi.spyOn(quoteBook, "subscribe").mockReturnValue(() => {});
    vi.spyOn(quoteBook, "get").mockReturnValue({
      quote: { symbol: "005930", price: 9_999, change: 1, changeRate: 0, volume: 1, t: kstSec("2026-12-04T17:00:00"), source: "realtime", venue: "combined" },
      limited: false,
      stale: false,
    });
    const latest: { current: IntradayFeedResult | null } = { current: null };
    function StockHarness({ range }: { readonly range: IndexRange }) {
      latest.current = useIntradaySeries([], "005930", range);
      return null;
    }
    const view = (range: IndexRange) => (
      <WindowVisibleProvider value={true}>
        <StockHarness range={range} />
      </WindowVisibleProvider>
    );
    const requested = () => fetchBarsPageMock.mock.calls.map(([query]) => query as Record<string, unknown>);

    const { rerender } = render(view("today"));
    await act(async () => { await Promise.resolve(); });
    expect(requested()[0]).toMatchObject({ symbol: "005930", venue: "krx", period: "1m", regularHours: true });
    expect(latest.current?.series.stock?.data?.lastPrice).toBe(2660);
    expect(latest.current?.days).toBeNull();

    fetchBarsPageMock.mockClear();
    fetchBarsPageMock.mockImplementation((params: { symbol: SymbolCode; period: BarsPage["period"] }) =>
      Promise.resolve(makePage(params.symbol, params.period, params.period === "D" ? [bar("2026-12-02T00:00:00", 2000)] : [bar("2026-12-03T09:00:00", 2100), bar("2026-12-04T09:00:00", 2200)])),
    );
    rerender(view("fiveDays"));
    await act(async () => { await Promise.resolve(); });
    expect(requested()[0]).toMatchObject({ symbol: "005930", period: "5m" });
    expect(latest.current?.days).toHaveLength(2);
    expect(latest.current?.series.stock?.data?.lastPct).toBeCloseTo(10);
  });
});
