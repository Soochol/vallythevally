// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { MARKET_SESSION_BOUNDARIES_KST, PRICE_LIMIT_REFRESHES_KST, afterHoursBoundariesKst, marketSessionBoundariesFor, priceLimitRefreshesKst, subscribeMarketBoundary, useMarketSessionSeconds, useServerClock, useServerSeconds } from "./serverClock";
import { useServerCalendarStore } from "./serverMode";
import { SAVED_CHART_BASE_SETTINGS } from "../chart/settings";
import { windowId } from "../layout/kinds";
import { useLayoutStore } from "../stores/layout";
import { marketSocket } from "../stores/realtime";
import { BookWindow } from "../features/book/BookWindow";
import { setupOrderEnv } from "../features/order/orderTestHarness";
import { renderWithProviders } from "../test/domHarness";
import { resetDomAfterEach } from "../test/domSetup";
import * as ladderMarketModule from "../features/market-window/ladderMarket";

resetDomAfterEach();

afterEach(() => {
  vi.useRealTimers();
  useServerClock.setState({ serverTimeOrigin: null });
  useServerCalendarStore.setState({ closedDays: [], openOverrides: [], tradingHours: {} });
  marketSocket.stop();
});

test("useServerSeconds 구독자 다수는 하나의 타이머를 공유한다", async () => {
  vi.useFakeTimers();
  const t0 = Date.parse("2026-11-09T10:00:00+09:00");
  vi.setSystemTime(t0);
  useServerClock.setState({ serverTimeOrigin: t0 - performance.now() });

  const timeoutSpy = vi.spyOn(globalThis, "setTimeout");
  const { result, unmount } = renderHook(() => [
    useServerSeconds(true),
    useServerSeconds(true),
    useServerSeconds(true),
    useServerSeconds(true),
    useServerSeconds(true),
  ]);
  expect(timeoutSpy).toHaveBeenCalledTimes(1);

  for (let i = 0; i < 10; i++) {
    await act(() => vi.advanceTimersByTimeAsync(1_000));
  }
  expect(timeoutSpy).toHaveBeenCalledTimes(11);
  expect(new Set(result.current)).toEqual(new Set([Math.floor(t0 / 1000) + 10]));

  timeoutSpy.mockRestore();
  unmount();
});

test("useMarketSessionSeconds는 정규장에서 60초 동안 깨지 않고 KST 세션 경계표의 모든 시각에 정확히 깬다", async () => {
  vi.useFakeTimers();
  const dayStartMs = Date.parse("2026-11-09T00:00:00+09:00");
  const regularMs = Date.parse("2026-11-09T10:00:00+09:00");
  vi.setSystemTime(regularMs);
  useServerClock.setState({ serverTimeOrigin: regularMs - performance.now() });

  const seen: number[] = [];
  const view = renderHook(() => {
    const sec = useMarketSessionSeconds(true, false);
    seen.push(sec);
    return sec;
  });
  const countBefore = seen.length;
  for (let i = 0; i < 60; i++) {
    await act(() => vi.advanceTimersByTimeAsync(1_000));
  }
  expect(seen.length).toBe(countBefore);
  view.unmount();

  for (const boundaryTod of MARKET_SESSION_BOUNDARIES_KST) {
    const targetSec = Math.floor(dayStartMs / 1000) + boundaryTod;
    const beforeMs = (targetSec - 1) * 1000;
    vi.setSystemTime(beforeMs);
    useServerClock.setState({ serverTimeOrigin: beforeMs - performance.now() });
    const hook = renderHook(() => useMarketSessionSeconds(true, false));
    expect(hook.result.current).toBe(targetSec - 1);
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(hook.result.current).toBe(targetSec);
    hook.unmount();
  }
});

test("useMarketSessionSeconds는 개장 지연일(수능) 시간외 경계에 깨고 tradingHours 갱신 시 즉시 다시 예약한다", async () => {
  vi.useFakeTimers();
  const csatHours = { openMinute: 600, closeMinute: 990 };
  const dayStartMs = Date.parse("2026-11-19T00:00:00+09:00");
  useServerCalendarStore.setState({
    closedDays: [],
    openOverrides: [],
    tradingHours: { "20261119": csatHours },
  });

  for (const boundaryTod of afterHoursBoundariesKst(csatHours)) {
    const targetSec = Math.floor(dayStartMs / 1000) + boundaryTod;
    const beforeMs = (targetSec - 1) * 1000;
    vi.setSystemTime(beforeMs);
    useServerClock.setState({ serverTimeOrigin: beforeMs - performance.now() });
    const hook = renderHook(() => useMarketSessionSeconds(true, false));
    expect(hook.result.current).toBe(targetSec - 1);
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(hook.result.current).toBe(targetSec);
    hook.unmount();
  }

  useServerCalendarStore.setState({ closedDays: [], openOverrides: [], tradingHours: {} });
  const beforeCsatPreMs = Date.parse("2026-11-19T09:29:59+09:00");
  vi.setSystemTime(beforeCsatPreMs);
  useServerClock.setState({ serverTimeOrigin: beforeCsatPreMs - performance.now() });
  const dynamicHook = renderHook(() => useMarketSessionSeconds(true, false));
  expect(dynamicHook.result.current).toBe(Math.floor(beforeCsatPreMs / 1000));
  await act(() => {
    useServerCalendarStore.setState({ tradingHours: { "20261119": csatHours } });
  });
  await act(() => vi.advanceTimersByTimeAsync(1_000));
  expect(dynamicHook.result.current).toBe(Math.floor(beforeCsatPreMs / 1000) + 1);
  dynamicHook.unmount();
});

test("useMarketSessionSeconds는 개장 지연일(수능)의 이동한 정규·마감 경계(09:49·09:50·10:00·16:20·16:31·16:33·16:35)에도 정확히 깬다", async () => {
  vi.useFakeTimers();
  const csatHours = { openMinute: 600, closeMinute: 990 };
  useServerCalendarStore.setState({
    closedDays: [],
    openOverrides: [],
    tradingHours: { "20261119": csatHours },
  });

  for (const clock of ["09:49:00", "09:50:00", "10:00:00", "16:20:00", "16:31:00", "16:33:00", "16:35:00"]) {
    const targetSec = Math.floor(Date.parse(`2026-11-19T${clock}+09:00`) / 1000);
    const beforeMs = (targetSec - 1) * 1000;
    vi.setSystemTime(beforeMs);
    useServerClock.setState({ serverTimeOrigin: beforeMs - performance.now() });
    const hook = renderHook(() => useMarketSessionSeconds(true, false));
    expect(hook.result.current).toBe(targetSec - 1);
    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(hook.result.current).toBe(targetSec);
    hook.unmount();
  }

  const csatBoundaries = marketSessionBoundariesFor(csatHours);
  expect(csatBoundaries).not.toContain(15 * 3600 + 30 * 60);
  expect(csatBoundaries).not.toContain(15 * 3600 + 31 * 60);
});

test("priceLimitRefreshesKst는 기본 거래시간과 개장 지연일 기준 시각 목록을 돌려준다", () => {
  const kstSec = (hour: number, minute: number) => hour * 3600 + minute * 60;
  expect(priceLimitRefreshesKst()).toBe(PRICE_LIMIT_REFRESHES_KST);
  expect(priceLimitRefreshesKst()).toEqual([kstSec(8, 0), kstSec(8, 30), kstSec(8, 50), kstSec(9, 0)]);
  expect(priceLimitRefreshesKst({ openMinute: 600, closeMinute: 990 })).toEqual([
    kstSec(8, 0),
    kstSec(9, 30),
    kstSec(9, 50),
    kstSec(10, 0),
  ]);
});

test("BookWindow는 VI가 꺼진 정규장 60초 동안 타이머 재계산을 0번만 수행한다", async () => {
  vi.useFakeTimers();
  const t0 = Date.parse("2026-11-09T10:00:00+09:00");
  vi.setSystemTime(t0);
  useServerClock.setState({ serverTimeOrigin: t0 - performance.now() });
  setupOrderEnv();
  useLayoutStore.setState((s) => ({
    ...s,
    layout: {
      ...s.layout,
      windows: [
        { id: windowId("cell-0"), link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SAVED_CHART_BASE_SETTINGS },
        { id: windowId("book-1"), link: "a", kind: "book" },
      ],
    },
  }));

  const spy = vi.spyOn(ladderMarketModule, "resolveLadderMarket");
  const view = renderWithProviders(<BookWindow id={windowId("book-1")} />);
  await act(() => vi.advanceTimersByTimeAsync(0));
  const afterMount = spy.mock.calls.length;

  for (let i = 0; i < 60; i++) {
    await act(() => vi.advanceTimersByTimeAsync(1_000));
  }
  expect(spy.mock.calls.length).toBe(afterMount);

  spy.mockRestore();
  view.client.clear();
  view.unmount();
});

test("장 경계를 계속 구독하는 곳이 있어도 새로 여는 화면은 마지막 경계가 아니라 지금 시각을 읽는다", async () => {
  vi.useFakeTimers({ now: Date.parse("2026-11-10T08:55:00+09:00") });
  useServerClock.setState({ serverTimeOrigin: null });
  const stop = subscribeMarketBoundary(() => {});
  const opened = Date.parse("2026-11-10T10:30:00+09:00");
  await vi.advanceTimersByTimeAsync(opened - Date.now());
  const hook = renderHook(() => useMarketSessionSeconds(true, false));
  const shown = hook.result.current;
  hook.unmount();
  stop();
  expect(shown).toBe(opened / 1000);
});
