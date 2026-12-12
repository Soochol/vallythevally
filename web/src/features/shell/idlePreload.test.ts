import { afterEach, expect, test, vi } from "vitest";
import { preloadWhenIdle } from "./idlePreload";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("브라우저가 한가해지면 미리 받기를 한 번씩 부른다", () => {
  const idle: (() => void)[] = [];
  vi.stubGlobal("requestIdleCallback", (run: () => void) => idle.push(run));
  const first = vi.fn();
  const second = vi.fn();
  preloadWhenIdle([first, second]);
  expect(first).not.toHaveBeenCalled();
  idle.forEach((run) => run());
  expect(first).toHaveBeenCalledOnce();
  expect(second).toHaveBeenCalledOnce();
});

test("한가할 때를 알 수 없는 브라우저는 잠시 뒤에 부른다", () => {
  vi.useFakeTimers();
  vi.stubGlobal("requestIdleCallback", undefined);
  const preload = vi.fn();
  preloadWhenIdle([preload]);
  expect(preload).not.toHaveBeenCalled();
  vi.runAllTimers();
  expect(preload).toHaveBeenCalledOnce();
});
