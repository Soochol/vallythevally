import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, test, vi } from "vitest";
import { retryDelay, shouldRetry } from "../../api/retry";
import { useServerClock } from "../../api/serverClock";
import type { LayoutReceipt } from "../../persist/layoutReceipt";
import { usePersistStore } from "../../stores/persist";
import { onlyDrawingRequests } from "../../test/drawingFetch";
import { DrawingSync } from "./sync";
import type { Drawing, DrawingBody } from "./types";

const NOW = 1_794_182_400_000;
const body: DrawingBody = {
  id: "d1",
  symbol: "005930",
  tool: "hline",
  points: [{ t: 1, price: 100 }],
  text: null,
  style: {},
  locked: false,
  hidden: false,
  periods: null,
  z: 1,
  group: null,
  scope: { kind: "symbol" },
  revision: 0,
};
const saved: Drawing = { ...body, revision: 1, updatedAt: 1 };

function fakeReceipt(): LayoutReceipt {
  return {
    holds: () => false,
    mark: () => 0,
    droppedSince: () => false,
    current: () => null,
    failed: () => false,
    subscribe: () => () => {},
  };
}

function setup(fetcher: typeof fetch) {
  const values: Record<string, string> = {};
  const storage = Object.defineProperties(values, {
    getItem: { value: (k: string) => values[k] ?? null },
    setItem: { writable: true, value: (k: string, value: string) => { values[k] = value; } },
    removeItem: { value: (k: string) => { delete values[k]; } },
  });
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("navigator", { locks: { request: (_name: string, work: () => unknown) => Promise.resolve().then(work) } });
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("document", new EventTarget());
  vi.stubGlobal("fetch", onlyDrawingRequests(fetcher));
  usePersistStore.getState().setPhase({ kind: "ready" });
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: (count, error) => shouldRetry(count, error),
        retryDelay: (count, error) => retryDelay(count, error),
        gcTime: Infinity,
      },
    },
  });
  return { client, sync: new DrawingSync(client, fakeReceipt()) };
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

test("첫 429에 retryAt이 있으면 기다린 뒤 두 번째 시도에서 성공하고 loadError를 남기지 않는다", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: NOW });
  vi.spyOn(Math, "random").mockReturnValue(0);
  let reads = 0;
  const { client, sync } = setup(async () => {
    reads += 1;
    if (reads === 1) return rateLimitedResponse(Math.floor(Date.now() / 1000) + 1);
    return Response.json([saved]);
  });
  activeClient = client;

  const loading = sync.load(body.symbol);
  await vi.advanceTimersByTimeAsync(0);
  expect(reads).toBe(1);

  await vi.advanceTimersByTimeAsync(1_000);
  await loading;

  expect(reads).toBe(2);
  expect(sync.loadError(body.symbol)).toBeNull();
  expect(sync.drawings(body.symbol).map((d) => d.id)).toEqual([body.id]);
});

test("세 번 연속 429가 나면 loadError를 설정하고 수동 refresh로 복구한다", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: NOW });
  vi.spyOn(Math, "random").mockReturnValue(0);
  let reads = 0;
  const { client, sync } = setup(async () => {
    reads += 1;
    if (reads <= 3) return rateLimitedResponse(Math.floor(Date.now() / 1000) + 1);
    return Response.json([saved]);
  });
  activeClient = client;

  const release = sync.acquire(body.symbol);
  await vi.advanceTimersByTimeAsync(0);
  expect(reads).toBe(1);

  await vi.advanceTimersByTimeAsync(1_000);
  expect(reads).toBe(2);

  await vi.advanceTimersByTimeAsync(1_000);
  expect(reads).toBe(3);
  expect(sync.loadError(body.symbol)).toContain("요청이 너무 잦습니다");
  expect(sync.drawings(body.symbol)).toEqual([]);

  sync.refresh();
  await vi.advanceTimersByTimeAsync(0);

  expect(reads).toBe(4);
  expect(sync.loadError(body.symbol)).toBeNull();
  expect(sync.drawings(body.symbol).map((d) => d.id)).toEqual([body.id]);
  release();
});
