// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useServerClock } from "../../stores/serverClock";
import { useOutageStore } from "./outageStore";
import { OUTAGE_PAUSE_CAP_SECONDS } from "./upstreamOutage";
import { useOutagePausedInterval } from "./useOutagePause";

const T0 = 1_800_000_000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(T0 * 1000);
  useServerClock.setState({ serverTimeOrigin: null });
  useOutageStore.setState({ outage: null, recoveries: 0 });
});

afterEach(() => vi.useRealTimers());

test("시세 중단 표시가 떠 있는 동안에는 폴링 간격을 끄고, 걷히면 원래 간격으로 돌아온다", () => {
  const { result } = renderHook(() => useOutagePausedInterval(5_000));
  expect(result.current).toBe(5_000);
  act(() => useOutageStore.getState().reportOutage(T0, T0 + 60));
  expect(result.current).toBe(false);
  act(() => useOutageStore.getState().clearOutage());
  expect(result.current).toBe(5_000);
});

test("배너를 닫으면 폴링 정지도 풀린다", () => {
  const { result } = renderHook(() => useOutagePausedInterval(5_000));
  act(() => useOutageStore.getState().reportOutage(T0, null));
  expect(result.current).toBe(false);
  act(() => useOutageStore.getState().dismissOutage());
  expect(result.current).toBe(5_000);
});

test("서버가 준 다음 확인 시각이 오면 걷히지 않았어도 폴링을 다시 돈다", () => {
  const { result } = renderHook(() => useOutagePausedInterval(5_000));
  act(() => useOutageStore.getState().reportOutage(T0, T0 + 60));
  expect(result.current).toBe(false);
  act(() => vi.advanceTimersByTime(59_000));
  expect(result.current).toBe(false);
  act(() => vi.advanceTimersByTime(2_000));
  expect(result.current).toBe(5_000);
});

test("다음 확인 시각이 아주 멀어도 상한 시간을 넘겨 멈추지 않는다", () => {
  const { result } = renderHook(() => useOutagePausedInterval(5_000));
  act(() => useOutageStore.getState().reportOutage(T0, T0 + 3_600));
  act(() => vi.advanceTimersByTime((OUTAGE_PAUSE_CAP_SECONDS - 1) * 1000));
  expect(result.current).toBe(false);
  act(() => vi.advanceTimersByTime(2_000));
  expect(result.current).toBe(5_000);
});

test("다음 확인 시각을 모르면 짧게만 멈춘다", () => {
  const { result } = renderHook(() => useOutagePausedInterval(5_000));
  act(() => useOutageStore.getState().reportOutage(T0, null));
  act(() => vi.advanceTimersByTime(31_000));
  expect(result.current).toBe(5_000);
});

test("폴링이 다시 점검 응답을 받으면 새 다음 확인 시각까지 다시 멈춘다", () => {
  const { result } = renderHook(() => useOutagePausedInterval(5_000));
  act(() => useOutageStore.getState().reportOutage(T0, T0 + 30));
  act(() => vi.advanceTimersByTime(31_000));
  expect(result.current).toBe(5_000);
  act(() => useOutageStore.getState().reportOutage(T0 + 31, T0 + 90));
  expect(result.current).toBe(false);
});
