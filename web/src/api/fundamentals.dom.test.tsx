// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { stubFetch } from "../test/domHarness";
import { resetDomAfterEach } from "../test/domSetup";
import { useFundamentalsWithFreshness } from "./queries";
import { useServerClock } from "./serverClock";

resetDomAfterEach();

afterEach(() => {
  vi.useRealTimers();
  useServerClock.setState({ serverTimeOrigin: null });
});

const TODAY = { symbol: "005930", upperLimit: 91_000, lowerLimit: 49_000 };

function openAt(time: string) {
  vi.useFakeTimers();
  const at = Date.parse(`2026-12-16T${time}+09:00`);
  vi.setSystemTime(at);
  useServerClock.setState({ serverTimeOrigin: at - performance.now() });
  const reply = { status: 200, body: TODAY as unknown };
  const { calls } = stubFetch(() => ({ ...reply }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const view = renderHook(() => useFundamentalsWithFreshness("005930"), { wrapper });
  const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  return { view, reply, calls, pass };
}

test.each(["08:29:50", "08:59:50"])("%s 뒤 경계의 재조회가 실패하면 이전 값은 남고 상·하한가 줄만 막히며 다시 받으면 풀린다", async (start) => {
  const { view, reply, pass } = openAt(start);
  await pass(1_000);
  expect(view.result.current.query.data?.upperLimit).toBe(91_000);
  expect(view.result.current.limitsUsable).toBe(true);

  reply.status = 500;
  await pass(12_000);
  expect(view.result.current.query.data?.upperLimit).toBe(91_000);
  expect(view.result.current.limitsUsable).toBe(false);

  reply.status = 200;
  reply.body = { ...TODAY, upperLimit: 92_000 };
  await pass(31_000);
  expect(view.result.current.query.data?.upperLimit).toBe(92_000);
  expect(view.result.current.limitsUsable).toBe(true);
});

test("받은 뒤에는 다음 경계까지 다시 묻지 않는다", async () => {
  const { calls, pass } = openAt("09:00:10");
  await pass(1_000);
  expect(calls).toHaveLength(1);
  await pass(180_000);
  expect(calls).toHaveLength(1);
});
