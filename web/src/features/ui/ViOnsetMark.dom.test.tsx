// @vitest-environment happy-dom
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ViState } from "../../api/generated/ViState";
import { resetDomAfterEach } from "../../test/domSetup";
import { ViOnsetMark } from "./ViOnsetMark";
import { VI_ONSET_REPEAT } from "./useViOnset";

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

beforeEach(() => {
  vi.useFakeTimers();
  mocks.states.clear();
});
afterEach(() => vi.useRealTimers());

const state = (active: boolean): ViState => ({ symbol: "005930", market: "krx", active, direction: "up", triggerPrice: 1, base: 1, triggeredAt: 1, releasedAt: null });

test("발동 신호는 부모 요소의 속성으로 켜고 끄며 부모는 다시 그리지 않는다", () => {
  let parentRenders = 0;
  function Parent() {
    parentRenders += 1;
    return <li data-testid="row"><ViOnsetMark code="005930" /></li>;
  }
  const view = render(<Parent />);
  const row = view.getByTestId("row");
  expect(row.hasAttribute("data-vi-onset")).toBe(false);
  const before = parentRenders;
  act(() => {
    mocks.states.set("005930:krx", state(true));
    mocks.listeners.forEach((listener) => listener());
  });
  expect(row.hasAttribute("data-vi-onset")).toBe(true);
  act(() => vi.advanceTimersByTime(600 * VI_ONSET_REPEAT));
  expect(row.hasAttribute("data-vi-onset")).toBe(false);
  expect(parentRenders).toBe(before);
});
