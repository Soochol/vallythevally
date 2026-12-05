// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { reportOrderFill } from "../order/orderSound";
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
