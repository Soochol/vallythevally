// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { TradingBalance } from "../../api/generated/TradingBalance";
import { useOutageStore } from "../../api/outage/outageStore";

const fetchBalance = vi.fn(async (): Promise<TradingBalance> => ({ holdings: [] }) as unknown as TradingBalance);

vi.mock("./orderApi", async (importOriginal) => ({ ...(await importOriginal<typeof import("./orderApi")>()), fetchBalance: () => fetchBalance() }));

import { BALANCE_POLL_MS, useAccountBalance } from "./useAccountBalance";

beforeEach(() => {
  vi.useFakeTimers();
  fetchBalance.mockClear();
  useOutageStore.setState({ outage: null, recoveries: 0 });
});

afterEach(() => vi.useRealTimers());

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return renderHook(() => useAccountBalance("acct", true), { wrapper });
}

test("시세 중단 표시가 떠 있는 동안 잔고 폴링이 멈췄다가 걷히면 다시 돈다", async () => {
  const view = mount();
  await act(() => vi.advanceTimersByTimeAsync(0));
  const first = fetchBalance.mock.calls.length;
  expect(first).toBeGreaterThanOrEqual(1);

  await act(() => vi.advanceTimersByTimeAsync(BALANCE_POLL_MS));
  expect(fetchBalance.mock.calls.length).toBe(first + 1);

  act(() => useOutageStore.getState().reportOutage(1_800_000_000, null));
  const paused = fetchBalance.mock.calls.length;
  await act(() => vi.advanceTimersByTimeAsync(BALANCE_POLL_MS * 4));
  expect(fetchBalance.mock.calls.length).toBe(paused);

  act(() => useOutageStore.getState().clearOutage());
  await act(() => vi.advanceTimersByTimeAsync(BALANCE_POLL_MS + 100));
  expect(fetchBalance.mock.calls.length).toBeGreaterThan(paused);
  view.unmount();
});
