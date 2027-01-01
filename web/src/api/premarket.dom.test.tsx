// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { PreMarketDaySeries } from "./generated/PreMarketDaySeries";
import { usePreMarketCompare } from "./premarket";

const DAYS = ["20261124", "20261125", "20261126", "20261127"];

function daySeries(date: string, source: PreMarketDaySeries["source"]): PreMarketDaySeries {
  return { date, source, points: [], lateDropPct: 0, classification: "flat", openPriceWon: null, return0900Pct: null, return0905Pct: null, return0910Pct: null };
}

let client: QueryClient;
let requestedDays: string[][];

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  vi.useFakeTimers();
  client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  requestedDays = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const days = new URL(url, "http://localhost").searchParams.get("days")?.split(",") ?? [];
      requestedDays.push(days);
      const series = days.map((date) => daySeries(date, date === "20261127" ? "flow" : "store"));
      return new Response(JSON.stringify({ symbol: "005930", series }), { status: 200 });
    }),
  );
});

afterEach(() => {
  cleanup();
  client.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test("30초 동안 지난 날은 한 번만 받고 오늘만 5초마다 다시 받는다", async () => {
  const { result } = renderHook(() => usePreMarketCompare("005930", DAYS), { wrapper });
  await vi.advanceTimersByTimeAsync(30_000);

  const pastRequests = requestedDays.filter((days) => !days.includes("20261127"));
  const todayRequests = requestedDays.filter((days) => days.includes("20261127"));
  expect(pastRequests).toEqual([["20261124", "20261125", "20261126"]]);
  expect(todayRequests.length).toBe(7);
  expect(todayRequests.every((days) => days.length === 1)).toBe(true);
  expect(result.current.data?.series.map((s) => s.date)).toEqual(DAYS);
});

test("오늘이 아직 도착하지 않았으면 합친 자료도 내놓지 않는다", () => {
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
  const { result } = renderHook(() => usePreMarketCompare("005930", DAYS), { wrapper });
  expect(result.current.data).toBeUndefined();
  expect(result.current.isLoading).toBe(true);
});

test("다시 시도는 지난 날이 실패하지 않았다면 오늘만 다시 받는다", async () => {
  const { result } = renderHook(() => usePreMarketCompare("005930", DAYS), { wrapper });
  await vi.advanceTimersByTimeAsync(1_000);
  const before = requestedDays.length;
  await act(async () => {
    await result.current.refetch();
  });
  expect(requestedDays.slice(before)).toEqual([["20261127"]]);
});

test("하루만 있으면 지난 날 조회 없이 오늘만 받는다", async () => {
  const { result } = renderHook(() => usePreMarketCompare("005930", ["20261127"]), { wrapper });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(requestedDays.every((days) => days.join(",") === "20261127")).toBe(true);
  expect(result.current.data?.series.map((s) => s.date)).toEqual(["20261127"]);
});

test("마지막 날이 실시간이 아니면 폴링하지 않는다", async () => {
  const { result } = renderHook(() => usePreMarketCompare("005930", ["20261124", "20261125"]), { wrapper });
  await vi.advanceTimersByTimeAsync(30_000);
  expect(requestedDays).toEqual([["20261124"], ["20261125"]]);
  expect(result.current.data?.series.map((s) => s.date)).toEqual(["20261124", "20261125"]);
});
