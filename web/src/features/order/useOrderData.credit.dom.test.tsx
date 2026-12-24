// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { GatewayErrorCode } from "../../api/generated/contract/GatewayErrorCode";
import { OrderRefused } from "../../orders/orders";

const credit = { calls: 0, code: "business_rejected" as GatewayErrorCode, text: "" };

vi.mock("./orderApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./orderApi")>()),
  fetchOpenOrders: async () => ({ orders: [] }),
  fetchCommands: async () => ({ commands: [] }),
  fetchExecutions: async () => ({ executions: [] }),
  fetchOrderable: async () => ({}),
  fetchCreditOrderable: async () => {
    credit.calls += 1;
    throw new OrderRefused({ code: credit.code, manualActionRequired: false }, credit.text);
  },
}));

import { useOrderData } from "./useOrderData";

const balanceState = { data: null, isError: false, isRefreshing: false, updatedAt: 0, refetch: () => {} };

beforeEach(() => {
  vi.useFakeTimers();
  credit.calls = 0;
});

afterEach(() => vi.useRealTimers());

async function openWithRejection(code: GatewayErrorCode, text: string) {
  credit.code = code;
  credit.text = text;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const view = renderHook(() => useOrderData("acct", "005930", true, 70_000, balanceState), { wrapper });
  await act(() => vi.advanceTimersByTimeAsync(100));
  return view;
}

test("신용계좌가 아니라는 거절을 받으면 신용 한도를 되풀이해 묻지 않는다", async () => {
  const view = await openWithRejection("business_rejected", "신용계좌 전용 조회입니다");
  expect(view.result.current.credit).toMatchObject({ kind: "unavailable", cause: "not_credit_account" });
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(credit.calls).toBe(1);
  view.unmount();
});

test("응답이 없으면 다시 받아 본 뒤 사유를 남기고 신용 한도를 계속 다시 묻는다", async () => {
  const view = await openWithRejection("broker_unavailable", "응답이 늦어지고 있습니다");
  expect(view.result.current.credit).toEqual({ kind: "loading" });
  await act(() => vi.advanceTimersByTimeAsync(8_000));
  expect(view.result.current.credit).toEqual({ kind: "unavailable", cause: "query_failed", reason: "응답이 늦어지고 있습니다" });
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(credit.calls).toBeGreaterThan(2);
  view.unmount();
});
