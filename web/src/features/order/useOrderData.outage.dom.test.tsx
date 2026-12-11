// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useOutageStore } from "../../api/outage/outageStore";

const calls = { open: 0, commands: 0, executions: 0 };

vi.mock("./orderApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./orderApi")>()),
  fetchOpenOrders: async () => {
    calls.open += 1;
    return { orders: [] };
  },
  fetchCommands: async () => {
    calls.commands += 1;
    return { commands: [] };
  },
  fetchExecutions: async () => {
    calls.executions += 1;
    return { executions: [] };
  },
}));

import { useOrderData } from "./useOrderData";

const balanceState = { data: null, isError: false, isRefreshing: false, updatedAt: 0, refetch: () => {} };

beforeEach(() => {
  vi.useFakeTimers();
  calls.open = 0;
  calls.commands = 0;
  calls.executions = 0;
  useOutageStore.setState({ outage: null, recoveries: 0 });
});

afterEach(() => vi.useRealTimers());

test("시세 중단 표시가 떠 있는 동안 미체결·주문 상태·체결 폴링이 멈췄다가 걷히면 다시 돈다", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const view = renderHook(() => useOrderData("acct", "005930", true, null, balanceState), { wrapper });
  await act(() => vi.advanceTimersByTimeAsync(0));
  await act(() => vi.advanceTimersByTimeAsync(5_000));
  expect(calls.open).toBeGreaterThanOrEqual(2);

  act(() => useOutageStore.getState().reportOutage(1_800_000_000, null));
  const paused = { ...calls };
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(calls).toEqual(paused);

  act(() => useOutageStore.getState().clearOutage());
  await act(() => vi.advanceTimersByTimeAsync(16_000));
  expect(calls.open).toBeGreaterThan(paused.open);
  expect(calls.commands).toBeGreaterThan(paused.commands);
  expect(calls.executions).toBeGreaterThan(paused.executions);
  view.unmount();
});
