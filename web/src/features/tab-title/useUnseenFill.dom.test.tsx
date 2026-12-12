// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import type { TradingExecutions } from "../../api/generated/TradingExecutions";
import { observeOrderExecutions, observeOrderFill, reportOrderFill } from "../../stores/orderSound";
import { resetDomAfterEach } from "../../test/domSetup";
import { useUnseenFill } from "./useUnseenFill";

resetDomAfterEach();

let visibility: DocumentVisibilityState = "visible";
Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });

afterEach(() => {
  visibility = "visible";
});

const fill = (orderNo: string) => reportOrderFill({ orderNo, code: "005930", side: "buy", price: 70_000, filledQuantity: 1, remaining: 0 });
const show = (state: DocumentVisibilityState) => act(() => {
  visibility = state;
  document.dispatchEvent(new Event("visibilitychange"));
});

test("보이는 탭에서 체결되면 보지 못한 체결이 아니다", () => {
  const { result } = renderHook(() => useUnseenFill());
  act(() => fill("a1"));
  expect(result.current).toBe(false);
});

test("가려진 탭에서 체결되면 보지 못한 체결이고 탭으로 돌아오면 지운다", () => {
  const { result } = renderHook(() => useUnseenFill());
  show("hidden");
  act(() => fill("a2"));
  expect(result.current).toBe(true);
  show("visible");
  expect(result.current).toBe(false);
});

test("호가주문창 없이 계좌 체결 알림만 온 가려진 탭도 보지 못한 체결로 센다", () => {
  const { result } = renderHook(() => useUnseenFill());
  show("hidden");
  act(() => observeOrderFill(new QueryClient(), "acct-1", { orderNo: "0001234", quantity: 10, cumulativeQuantity: 10 }));
  expect(result.current).toBe(true);
  show("visible");
  expect(result.current).toBe(false);
});

test("호가주문창 없이 체결 내역이 늘어난 가려진 탭도 보지 못한 체결로 센다", () => {
  const client = new QueryClient();
  const snapshot = (quantity: number): TradingExecutions => ({
    accountRef: "acct-2",
    day: "2026-11-09",
    executions: [{ orderNo: "0009999", code: "005930", name: "삼성전자", side: "buy", quantity, price: 70_000, time: "10:00:00", venue: "krx" }],
  });
  const { result } = renderHook(() => useUnseenFill());
  act(() => observeOrderExecutions(client, snapshot(5)));
  show("hidden");
  act(() => observeOrderExecutions(client, snapshot(8)));
  expect(result.current).toBe(true);
});

test("보이는 탭의 계좌 체결 알림은 보지 못한 체결이 아니다", () => {
  const { result } = renderHook(() => useUnseenFill());
  act(() => observeOrderFill(new QueryClient(), "acct-3", { orderNo: "0007777", quantity: 1, cumulativeQuantity: 1 }));
  expect(result.current).toBe(false);
});
