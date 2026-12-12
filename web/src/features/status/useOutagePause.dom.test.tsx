// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useRealtimeStore } from "../../stores/realtime";
import { useServerClock } from "../../stores/serverClock";
import { useOutageStore } from "../../api/outage/outageStore";
import { OUTAGE_PAUSE_CAP_SECONDS } from "../../api/outage/upstreamOutage";
import { useOutagePausedInterval } from "./useOutagePause";

const T0 = 1_800_000_000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "performance", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(T0 * 1000);
  useServerClock.setState({ serverTimeOrigin: null });
  useOutageStore.setState({ outage: null, recoveries: 0 });
  useRealtimeStore.setState({ connection: { socket: "connecting" } });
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

test("실시간이 살아 있으면 조회가 막혀도 주문·계좌 폴링을 멈추지 않는다", () => {
  const { result } = renderHook(() => useOutagePausedInterval(5_000));
  act(() => useRealtimeStore.setState({ connection: { socket: "open", status: { realtime: "live", since: T0, backfilling: false } } }));
  act(() => useOutageStore.getState().reportOutage(T0, null, true));
  expect(result.current).toBe(5_000);
  act(() => useRealtimeStore.setState({ connection: { socket: "open", status: { realtime: "reconnecting", since: T0, backfilling: false } } }));
  expect(result.current).toBe(false);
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

test("서버 시계 기준이 대기 중에 늦게 잡혀 서버가 더 늦어도 마감 시각에 정지가 풀린다", () => {
  const { result } = renderHook(() => useOutagePausedInterval(5_000));
  act(() => useOutageStore.getState().reportOutage(T0, T0 + 30));
  expect(result.current).toBe(false);
  act(() => useServerClock.getState().observe(new Date((T0 - 5) * 1000).toUTCString(), performance.now()));
  act(() => vi.advanceTimersByTime(31_000));
  expect(result.current).toBe(false);
  act(() => vi.advanceTimersByTime(5_000));
  expect(result.current).toBe(5_000);
});

test("서버 시계가 클라이언트보다 빨라도 새 기준에 맞춰 일찍 풀린다", () => {
  const { result } = renderHook(() => useOutagePausedInterval(5_000));
  act(() => useOutageStore.getState().reportOutage(T0, T0 + 30));
  act(() => useServerClock.getState().observe(new Date((T0 + 10) * 1000).toUTCString(), performance.now()));
  act(() => vi.advanceTimersByTime(21_000));
  expect(result.current).toBe(5_000);
});
