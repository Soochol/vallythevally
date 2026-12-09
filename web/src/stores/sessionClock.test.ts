// @vitest-environment happy-dom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useServerClock } from "./serverClock";
import { sessionNow, useSessionClock, useStageSecond } from "./sessionClock";

const START = Date.parse("2026-11-18T08:49:57+09:00");

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
  useServerClock.setState({ serverTimeOrigin: null });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const secondOf = (now: number): number => now;
const minuteOf = (now: number): number => Math.floor(now / 60);

describe("sessionClock", () => {
  it("구독자가 몇이든 타이머는 하나이고 마지막 구독자가 떠나면 멈춘다", () => {
    expect(vi.getTimerCount()).toBe(0);
    const first = renderHook(() => useSessionClock(true, secondOf));
    const second = renderHook(() => useSessionClock(true, secondOf));
    const third = renderHook(() => useSessionClock(true, minuteOf));
    expect(vi.getTimerCount()).toBe(1);
    first.unmount();
    second.unmount();
    expect(vi.getTimerCount()).toBe(1);
    third.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("꺼 둔 구독은 타이머를 만들지 않는다", () => {
    const hook = renderHook(() => useSessionClock(false, secondOf));
    expect(vi.getTimerCount()).toBe(0);
    hook.unmount();
  });

  it("초 단위 값은 매초 다시 그리고 분 단위 값은 분이 바뀔 때만 다시 그린다", () => {
    let secondRenders = 0;
    let minuteRenders = 0;
    renderHook(() => {
      secondRenders += 1;
      return useSessionClock(true, secondOf);
    });
    renderHook(() => {
      minuteRenders += 1;
      return useSessionClock(true, minuteOf);
    });
    const secondBefore = secondRenders;
    const minuteBefore = minuteRenders;
    for (let tick = 0; tick < 2; tick += 1) {
      act(() => {
        vi.advanceTimersByTime(1_000);
      });
    }
    expect(secondRenders - secondBefore).toBe(2);
    expect(minuteRenders).toBe(minuteBefore);
  });

  it("서버 시계 기준으로 지금을 읽는다", () => {
    useServerClock.setState({ serverTimeOrigin: START + 30_000 - performance.now() });
    expect(sessionNow()).toBe(Math.floor((START + 30_000) / 1000));
  });

  it("서버 시계 원점이 바뀌면 구독자에게 바로 알린다", () => {
    const hook = renderHook(() => useSessionClock(true, secondOf));
    const before = hook.result.current;
    act(() => {
      useServerClock.setState({ serverTimeOrigin: START + 10_000 - performance.now() });
    });
    expect(hook.result.current).toBe(before + 10);
    hook.unmount();
  });

  it("구간 값은 구간이 바뀔 때만 바뀌고 그동안 대표 시각은 그대로다", () => {
    const stageOf = (now: number): string => (now < Math.floor(Date.parse("2026-11-18T08:50:00+09:00") / 1000) ? "before" : "after");
    const renders: number[] = [];
    const hook = renderHook(() => {
      const second = useStageSecond(true, stageOf);
      renders.push(second);
      return second;
    });
    const start = hook.result.current;
    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(hook.result.current).toBe(start);
    expect(renders).toHaveLength(1);
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(hook.result.current).toBe(Math.floor(Date.parse("2026-11-18T08:50:00+09:00") / 1000));
    expect(renders).toHaveLength(2);
    hook.unmount();
  });
});
