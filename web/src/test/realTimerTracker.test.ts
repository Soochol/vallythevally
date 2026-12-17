import { expect, test } from "vitest";
import { createRealTimerTracker, getGlobalRealTimerTracker, type ClearIntervalFn, type ClearTimeoutFn, type SetIntervalFn, type SetTimeoutFn, type TimerHost } from "./realTimerTracker";

function createSyntheticHost() {
  let nextId = 1;
  const scheduledTimeouts = new Map<number, () => void>();
  const scheduledIntervals = new Map<number, () => void>();

  const setTimeout: SetTimeoutFn = (handler, _timeout, ...args) => {
    const id = nextId++;
    if (typeof handler === "function") {
      scheduledTimeouts.set(id, () => { handler(...args); });
    }
    return id;
  };
  const clearTimeout: ClearTimeoutFn = (id) => {
    if (typeof id === "number") scheduledTimeouts.delete(id);
  };
  const setInterval: SetIntervalFn = (handler, _timeout, ...args) => {
    const id = nextId++;
    if (typeof handler === "function") {
      scheduledIntervals.set(id, () => { handler(...args); });
    }
    return id;
  };
  const clearInterval: ClearIntervalFn = (id) => {
    if (typeof id === "number") scheduledIntervals.delete(id);
  };

  const host: TimerHost = { setTimeout, clearTimeout, setInterval, clearInterval };
  return {
    host,
    scheduledTimeouts,
    scheduledIntervals,
    fireTimeout(id: number) {
      const fn = scheduledTimeouts.get(id);
      scheduledTimeouts.delete(id);
      fn?.();
    },
  };
}

test("install은 새 호스트의 setTimeout과 setInterval을 감싸고 clear가 남은 타이머를 모두 취소한다", () => {
  const { host, scheduledTimeouts, scheduledIntervals } = createSyntheticHost();
  const originalSetTimeout = host.setTimeout;
  const tracker = createRealTimerTracker(host);
  tracker.install();

  expect(host.setTimeout).not.toBe(originalSetTimeout);
  let fired = 0;
  host.setTimeout(() => { fired += 1; }, 10);
  host.setInterval(() => { fired += 1; }, 10);
  expect(scheduledTimeouts.size).toBe(1);
  expect(scheduledIntervals.size).toBe(1);

  tracker.clear();
  expect(scheduledTimeouts.size).toBe(0);
  expect(scheduledIntervals.size).toBe(0);
  expect(fired).toBe(0);
});

test("만료되거나 clearTimeout으로 취소된 타이머는 추적에서 제거된다", () => {
  const { host, scheduledTimeouts, fireTimeout } = createSyntheticHost();
  const tracker = createRealTimerTracker(host);
  tracker.install();

  const calls: string[] = [];
  const first = host.setTimeout((label: string) => { calls.push(label); }, 5, "a");
  const second = host.setTimeout(() => { calls.push("b"); }, 5);
  host.clearTimeout(second);
  expect(scheduledTimeouts.size).toBe(1);

  fireTimeout(first);
  expect(calls).toEqual(["a"]);
  tracker.clear();
  expect(scheduledTimeouts.size).toBe(0);
});

test("전역 함수를 직접 덮어써도 install을 다시 부르면 추적 래퍼를 복원한다", () => {
  const { host, scheduledTimeouts } = createSyntheticHost();
  const tracker = createRealTimerTracker(host);
  tracker.install();
  const wrappedSetTimeout = host.setTimeout;

  host.setTimeout = () => 999;
  tracker.install();
  expect(host.setTimeout).toBe(wrappedSetTimeout);

  host.setTimeout(() => {}, 10);
  tracker.clear();
  expect(scheduledTimeouts.size).toBe(0);
});

test("getGlobalRealTimerTracker는 같은 호스트에서 하나의 인스턴스만 반환한다", () => {
  const { host } = createSyntheticHost();
  const first = getGlobalRealTimerTracker(host);
  const second = getGlobalRealTimerTracker(host);
  expect(second).toBe(first);
});
