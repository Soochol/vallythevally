import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useServerClock } from "../api/serverClock";
import { encodeHogaSpan } from "./hogaDecode";
import { HogaSpanLoader } from "./spanLoader";

const NOW_MS = 1_800_000_000_000;

function sampleSpanBuffer(): ArrayBuffer {
  const m545 = 545 * 60_000;
  return encodeHogaSpan({
    date: 20261125,
    startMinute: 545,
    lengthMinutes: 5,
    symbol: "005930_AL",
    streams: [
      {
        kind: "book",
        columns: {
          recv_ms: [m545 + 1_000],
          t_s: [32_701],
          ask_px1: [71_200],
          bid_px1: [71_100],
          ask_qty1: [100],
          bid_qty1: [120],
          ask_total: [1_000],
          bid_total: [1_100],
        },
      },
    ],
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: NOW_MS });
  vi.spyOn(Math, "random").mockReturnValue(0);
  vi.stubGlobal("Worker", undefined);
  useServerClock.setState({ serverTimeOrigin: null });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  useServerClock.setState({ serverTimeOrigin: null });
});

test("HogaSpanLoader는 인라인 GET 429 retryAt을 실패 표시 없이 재시도해 성공한다", async () => {
  const buffer = sampleSpanBuffer();
  let calls = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        return Response.json(
          { code: "rate_limited", retryAt: Math.floor(Date.now() / 1000) + 1 },
          { status: 429, headers: { Date: new Date(Date.now()).toUTCString() } },
        );
      }
      return new Response(buffer.slice(0), { status: 200 });
    }),
  );

  const loader = new HogaSpanLoader();
  const updates: Array<string | null> = [];
  loader.onUpdate = (_key, span) => updates.push(span?.symbol ?? null);

  loader.request("k1", "/api/replay/span/1");
  await vi.advanceTimersByTimeAsync(100);
  expect(calls).toBe(1);
  expect(loader.isPending("k1")).toBe(true);
  expect(loader.hasFailed("k1")).toBe(false);
  expect(updates).toEqual([]);

  await vi.advanceTimersByTimeAsync(1_000);
  expect(calls).toBe(2);
  expect(loader.hasFailed("k1")).toBe(false);
  expect(loader.peek("k1")?.symbol).toBe("005930_AL");
  expect(updates).toEqual(["005930_AL"]);
  loader.dispose();
});

test("HogaSpanLoader는 3번 연속 429면 실패로 표시하고 clear와 dispose는 재시도 대기를 중단한다", async () => {
  let failCalls = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      failCalls += 1;
      return Response.json(
        { code: "rate_limited", retryAt: Math.floor(Date.now() / 1000) + 1 },
        { status: 429, headers: { Date: new Date(Date.now()).toUTCString() } },
      );
    }),
  );

  const loader = new HogaSpanLoader();
  loader.request("k-fail", "/api/replay/span/fail");
  await vi.advanceTimersByTimeAsync(5_000);
  expect(failCalls).toBe(3);
  expect(loader.hasFailed("k-fail")).toBe(true);

  let clearCalls = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      clearCalls += 1;
      return Response.json(
        { code: "rate_limited", retryAt: Math.floor(Date.now() / 1000) + 10 },
        { status: 429, headers: { Date: new Date(Date.now()).toUTCString() } },
      );
    }),
  );
  loader.request("k-clear", "/api/replay/span/clear");
  await vi.advanceTimersByTimeAsync(100);
  expect(clearCalls).toBe(1);
  loader.clear();
  await vi.advanceTimersByTimeAsync(20_000);
  expect(clearCalls).toBe(1);
  loader.dispose();
});
