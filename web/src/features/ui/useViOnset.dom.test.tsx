// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ViState } from "../../api/generated/ViState";
import { resetDomAfterEach } from "../../test/domSetup";
import { useViOnset, VI_ONSET_REPEAT } from "./useViOnset";

const mocks = vi.hoisted(() => ({ states: new Map<string, unknown>(), listeners: new Set<() => void>() }));

vi.mock("../../stores/symbolVi", async () => {
  const react = await import("react");
  return {
    useSymbolVi: (code: string, market: string) =>
      react.useSyncExternalStore(
        (listener) => {
          mocks.listeners.add(listener);
          return () => mocks.listeners.delete(listener);
        },
        () => mocks.states.get(`${code}:${market}`) ?? null,
      ),
  };
});

resetDomAfterEach();

const vi_ = (active: boolean): ViState => ({ symbol: "005930", market: "krx", active, direction: "up", triggerPrice: 1, base: 1, triggeredAt: 1, releasedAt: null });

const setKrx = (state: ViState | null) => {
  act(() => {
    mocks.states.set("005930:krx", state);
    mocks.listeners.forEach((listener) => listener());
  });
};

beforeEach(() => {
  vi.useFakeTimers();
  mocks.states.clear();
});
afterEach(() => vi.useRealTimers());

test("이미 발동 중인 채로 시작하면 신호를 내지 않는다", () => {
  mocks.states.set("005930:krx", vi_(true));
  const { result } = renderHook(() => useViOnset("005930"));
  expect(result.current).toBe(false);
});

test("발동하는 순간 신호가 켜지고 600ms 두 번 뒤에 꺼진다", () => {
  const { result } = renderHook(() => useViOnset("005930"));
  setKrx(vi_(true));
  expect(result.current).toBe(true);
  act(() => vi.advanceTimersByTime(600 * VI_ONSET_REPEAT - 1));
  expect(result.current).toBe(true);
  act(() => vi.advanceTimersByTime(1));
  expect(result.current).toBe(false);
});

test("해제돼도 이미 켠 신호는 끝까지 간다", () => {
  const { result } = renderHook(() => useViOnset("005930"));
  setKrx(vi_(true));
  setKrx(vi_(false));
  expect(result.current).toBe(true);
  act(() => vi.advanceTimersByTime(600 * VI_ONSET_REPEAT));
  expect(result.current).toBe(false);
});
