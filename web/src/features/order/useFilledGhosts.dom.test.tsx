// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { TradingOpenOrder } from "../../api/generated/TradingOpenOrder";
import { groupKey, type PriceGroup } from "./orderRules";
import { markOrderFilled, subscribeOrderFills, type OrderFillReport } from "../../stores/orderSound";
import { useFilledGhosts } from "./useFilledGhosts";

const T0 = Date.parse("2026-12-07T10:00:00+09:00");
let nextNo = 0;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  vi.setSystemTime(T0);
});

afterEach(() => vi.useRealTimers());

const orderOf = (orderNo: string, quantity: number, openQuantity: number): TradingOpenOrder =>
  ({ orderNo, code: "005930", name: "삼성전자", side: "buy", quantity, price: 70_000, openQuantity, status: "접수", orderedAt: "100000", originalOrderNo: null, venue: "krx" }) as TradingOpenOrder;

const groupsOf = (...orders: TradingOpenOrder[]): ReadonlyMap<string, PriceGroup> =>
  orders.length === 0 ? new Map() : new Map([[groupKey("buy", 70_000), { side: "buy", price: 70_000, quantity: orders.reduce((sum, order) => sum + order.openQuantity, 0), orders }]]);

function mount(initial: ReadonlyMap<string, PriceGroup>) {
  const reports: OrderFillReport[] = [];
  const stop = subscribeOrderFills((report) => reports.push(report));
  const view = renderHook(({ groups }) => useFilledGhosts(groups), { initialProps: { groups: initial } });
  return { reports, view, stop };
}

const tick = (ms: number) => act(() => vi.advanceTimersByTime(ms));

test("전량 체결로 미체결에서 사라지면 체결을 알리고 전량 체결 고스트를 잠깐 둔다", () => {
  const orderNo = `full-${nextNo++}`;
  const { reports, view, stop } = mount(groupsOf(orderOf(orderNo, 10, 10)));
  tick(1_000);
  markOrderFilled(orderNo);
  tick(500);
  view.rerender({ groups: groupsOf() });
  expect(reports).toEqual([{ orderNo, code: "005930", side: "buy", price: 70_000, filledQuantity: 10, remaining: 0 }]);
  expect(view.result.current.size).toBe(1);
  tick(1_000);
  expect(view.result.current.size).toBe(0);
  stop();
});

test("일부 체결이 반영된 뒤 남은 수량을 취소해 목록에서 사라져도 체결로 알리지 않는다", () => {
  const orderNo = `partial-${nextNo++}`;
  const { reports, view, stop } = mount(groupsOf(orderOf(orderNo, 10, 10)));
  tick(1_000);
  markOrderFilled(orderNo);
  tick(500);
  view.rerender({ groups: groupsOf(orderOf(orderNo, 10, 7)) });
  expect(reports).toEqual([{ orderNo, code: "005930", side: "buy", price: 70_000, filledQuantity: 3, remaining: 7 }]);
  tick(3_000);
  view.rerender({ groups: groupsOf() });
  expect(reports).toHaveLength(1);
  expect(view.result.current.size).toBe(0);
  stop();
});

test("일부 체결 뒤 나머지가 다시 체결돼 사라지면 총 체결 수량으로 알린다", () => {
  const orderNo = `rest-${nextNo++}`;
  const { reports, view, stop } = mount(groupsOf(orderOf(orderNo, 10, 10)));
  tick(1_000);
  markOrderFilled(orderNo);
  tick(500);
  view.rerender({ groups: groupsOf(orderOf(orderNo, 10, 7)) });
  tick(2_000);
  markOrderFilled(orderNo);
  tick(500);
  view.rerender({ groups: groupsOf() });
  expect(reports.at(-1)).toMatchObject({ orderNo, filledQuantity: 10, remaining: 0 });
  expect(view.result.current.size).toBe(1);
  stop();
});
