// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { PULSE_MS } from "../../lib/motion";
import { type DayPrices, useRenewedDayTags } from "./PriceLadder";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const prices = (high: number, low: number): DayPrices => ({ open: 70_000, high, low });

function mount(initial: DayPrices) {
  return renderHook(({ dayPrices }) => useRenewedDayTags(dayPrices), { initialProps: { dayPrices: initial } });
}

test("고가가 올라 갱신되면 맥동 표시가 켜지고 시간이 지나면 꺼진다", () => {
  const view = mount(prices(71_000, 69_000));
  view.rerender({ dayPrices: prices(71_500, 69_000) });
  expect([...view.result.current]).toEqual(["high"]);
  act(() => vi.advanceTimersByTime(PULSE_MS));
  expect(view.result.current.size).toBe(0);
});

test("맥동 중에 갱신이 아닌 방향으로 고가·저가가 바뀌면 표시를 바로 거둔다", () => {
  const view = mount(prices(71_000, 69_000));
  view.rerender({ dayPrices: prices(71_500, 69_000) });
  expect(view.result.current.size).toBe(1);
  act(() => vi.advanceTimersByTime(PULSE_MS / 2));
  view.rerender({ dayPrices: prices(70_500, 69_500) });
  expect(view.result.current.size).toBe(0);
  act(() => vi.advanceTimersByTime(PULSE_MS * 2));
  expect(view.result.current.size).toBe(0);
});

test("갱신 뒤 곧바로 다른 쪽이 또 갱신되면 새 갱신만 맥동한다", () => {
  const view = mount(prices(71_000, 69_000));
  view.rerender({ dayPrices: prices(71_500, 69_000) });
  view.rerender({ dayPrices: prices(71_500, 68_500) });
  expect([...view.result.current]).toEqual(["low"]);
});
