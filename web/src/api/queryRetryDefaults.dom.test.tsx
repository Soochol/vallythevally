// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { useBookReplayAccess } from "./bookReplay";
import { financialsQuery } from "./financials";
import { heatmapCatalogQuery } from "./heatmapCatalog";
import { kiwoomThemeMembersQuery, kiwoomThemesQuery } from "./kiwoomThemes";
import { usePreMarketDays } from "./premarket";
import { askUntilSettled } from "./received";
import { retryDelay, shouldRetry } from "./retry";
import { useServerClock } from "./serverClock";
import { krxDayOpenQuery, krxReleaseBarsQuery } from "./userData";
import { krxCloseDailyQuery } from "../features/market-window/useKrxClose";
import { useDayStrength } from "../features/trades/useDayStrength";
import { tradingExecutionHistoryQuery, tradingExecutionsQuery } from "../journal/tradingApi";
import { marketIndexQuery } from "../session/marketOverview";
import type { BookReplayAccess } from "./generated/BookReplayAccess";

const NOW = 1_794_182_400_000;

function createAppQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: (count, error) => shouldRetry(count, error),
        retryDelay: (count, error) => retryDelay(count, error),
        refetchOnWindowFocus: false,
      },
    },
  });
}

function rateLimitedResponse(retryAt: number): Response {
  return Response.json(
    { error: { code: "rate_limited", message: "요청이 너무 잦습니다", reason: "rate_limited", retryAt, manualActionRequired: false } },
    { status: 429 },
  );
}

let activeClient: QueryClient | null = null;

afterEach(() => {
  activeClient?.clear();
  activeClient = null;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useServerClock.setState({ serverTimeOrigin: null });
});

test("대표 queryOptions 팩토리는 retry: false를 고정하지 않는다", () => {
  const optionsList = [
    kiwoomThemesQuery(1),
    kiwoomThemeMembersQuery("319", true, 1),
    financialsQuery({ symbol: "005930", period: "Y" }),
    heatmapCatalogQuery(true),
    krxDayOpenQuery("005930", "2026-12-18"),
    krxReleaseBarsQuery("005930", 1_794_182_400),
    askUntilSettled(async () => "ok", () => true),
    marketIndexQuery("kospi"),
    tradingExecutionsQuery(null, true),
    tradingExecutionHistoryQuery(null, null, true),
    krxCloseDailyQuery("005930", 20_000),
  ];

  for (const options of optionsList) {
    expect("retry" in options ? options.retry : undefined).not.toBe(false);
  }
});

async function advanceAndFlush(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
    await Promise.resolve();
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(20);
  });
}

test("대표 React Query 훅은 retry: false를 두지 않고 429 retryAt에 두 번째 시도에서 성공한다", async () => {
  vi.useFakeTimers({ now: NOW });
  vi.spyOn(Math, "random").mockReturnValue(0);
  const access: BookReplayAccess = { available: true };
  let calls = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      calls += 1;
      if (calls === 1) return rateLimitedResponse(Math.floor(Date.now() / 1000) + 1);
      return Response.json(access);
    }),
  );

  const client = createAppQueryClient();
  activeClient = client;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );

  const { result } = renderHook(() => useBookReplayAccess(), { wrapper });
  await advanceAndFlush(0);
  expect(calls).toBe(1);
  expect(client.getQueryCache().getAll().every((q) => q.options.retry !== false)).toBe(true);

  await advanceAndFlush(1_000);
  expect(calls).toBe(2);
  expect(result.current.isSuccess).toBe(true);
  expect(result.current.data).toEqual(access);
});

test("세 번 연속 429면 실패하고 refetch()로 다시 복구된다", async () => {
  vi.useFakeTimers({ now: NOW });
  vi.spyOn(Math, "random").mockReturnValue(0);
  let calls = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      calls += 1;
      if (calls <= 3) return rateLimitedResponse(Math.floor(Date.now() / 1000) + 1);
      return Response.json(["20261218"]);
    }),
  );

  const client = createAppQueryClient();
  activeClient = client;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );

  const { result } = renderHook(
    () => ({
      days: usePreMarketDays("005930", true),
      strength: useDayStrength("005930", null, false),
    }),
    { wrapper },
  );

  await advanceAndFlush(0);
  expect(calls).toBe(1);
  await advanceAndFlush(1_000);
  expect(calls).toBe(2);
  await advanceAndFlush(1_000);
  expect(calls).toBe(3);

  expect(result.current.days.isError).toBe(true);
  expect(client.getQueryCache().getAll().every((q) => q.options.retry !== false)).toBe(true);

  await act(async () => {
    await result.current.days.refetch();
    await vi.advanceTimersByTimeAsync(20);
  });

  expect(calls).toBe(4);
  expect(result.current.days.isSuccess).toBe(true);
  expect(result.current.days.data).toEqual(["20261218"]);
});
