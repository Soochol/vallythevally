// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { stubFetch } from "../test/domHarness";
import { resetDomAfterEach } from "../test/domSetup";
import { useFundamentals } from "./queries";
import { useServerClock } from "./serverClock";
import { useServerCalendarStore } from "./serverMode";

resetDomAfterEach();

afterEach(() => {
  vi.useRealTimers();
  useServerClock.setState({ serverTimeOrigin: null });
  useServerCalendarStore.setState({ closedDays: [], openOverrides: [], tradingHours: {} });
});

const TODAY = { symbol: "005930", upperLimit: 91_000, lowerLimit: 49_000 };

function openAt(time: string, date = "2026-12-16") {
  vi.useFakeTimers();
  const at = Date.parse(`${date}T${time}+09:00`);
  vi.setSystemTime(at);
  useServerClock.setState({ serverTimeOrigin: at - performance.now() });
  const reply = { status: 200, body: TODAY as unknown };
  const { calls } = stubFetch(() => ({ ...reply }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const view = renderHook(() => useFundamentals("005930"), { wrapper });
  const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  return { view, reply, calls, pass };
}

test.each(["08:29:50", "08:59:50"])("%s 뒤 경계의 재조회가 실패하면 이전 값이 남고 다시 받으면 새 값으로 바뀐다", async (start) => {
  const { view, reply, pass } = openAt(start);
  await pass(1_000);
  expect(view.result.current.data?.upperLimit).toBe(91_000);

  reply.status = 500;
  await pass(12_000);
  expect(view.result.current.data?.upperLimit).toBe(91_000);

  reply.status = 200;
  reply.body = { ...TODAY, upperLimit: 92_000 };
  await pass(31_000);
  expect(view.result.current.data?.upperLimit).toBe(92_000);
});

test("받은 뒤에는 다음 경계까지 다시 묻지 않는다", async () => {
  const { calls, pass } = openAt("09:00:10");
  await pass(1_000);
  expect(calls).toHaveLength(1);
  await pass(180_000);
  expect(calls).toHaveLength(1);
});

test("개장 지연일에는 08:30·08:50·09:00에 재조회하지 않고 09:30·09:50·10:00에 다시 받는다", async () => {
  useServerCalendarStore.setState({
    closedDays: [],
    openOverrides: [],
    tradingHours: { "20261119": { openMinute: 600, closeMinute: 990 } },
  });
  const { calls, pass } = openAt("08:29:50", "2026-11-19");
  await pass(1_000);
  expect(calls).toHaveLength(1);

  await pass(31 * 60 * 1_000);
  expect(calls).toHaveLength(1);

  await pass(30 * 60 * 1_000);
  expect(calls).toHaveLength(2);

  await pass(20 * 60 * 1_000);
  expect(calls).toHaveLength(3);

  await pass(10 * 60 * 1_000);
  expect(calls).toHaveLength(4);
});
