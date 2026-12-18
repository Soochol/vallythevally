import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useServerClock } from "../../api/serverClock";
import { encodeHogaSpan } from "../../replay/hogaDecode";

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
  vi.resetModules();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: NOW_MS });
  vi.spyOn(Math, "random").mockReturnValue(0);
  useServerClock.setState({ serverTimeOrigin: null });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  useServerClock.setState({ serverTimeOrigin: null });
});

test("hogaWorker는 429 retryAt을 재시도해 payload를 보내고 3번 연속이면 error를 보낸다", async () => {
  const posted: Array<{ id: number; payload?: unknown; error?: string }> = [];
  const fakeSelf: { onmessage: ((event: MessageEvent<{ id: number; url: string }>) => void) | null; postMessage: (msg: { id: number; payload?: unknown; error?: string }) => void } = {
    onmessage: null,
    postMessage: (msg) => posted.push(msg),
  };
  vi.stubGlobal("self", fakeSelf);
  await import("./hogaWorker");
  expect(fakeSelf.onmessage).not.toBeNull();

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

  fakeSelf.onmessage!({ data: { id: 1, url: "/api/replay/span/1" } } as MessageEvent<{ id: number; url: string }>);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(calls).toBe(2);
  expect(posted).toHaveLength(1);
  expect(posted[0]?.id).toBe(1);
  expect(posted[0]?.payload).toBeDefined();

  let failCalls = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      failCalls += 1;
      return Response.json(
        { code: "rate_limited", message: "잠시 뒤", retryAt: Math.floor(Date.now() / 1000) + 1 },
        { status: 429, headers: { Date: new Date(Date.now()).toUTCString() } },
      );
    }),
  );
  fakeSelf.onmessage!({ data: { id: 2, url: "/api/replay/span/2" } } as MessageEvent<{ id: number; url: string }>);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(failCalls).toBe(3);
  expect(posted).toHaveLength(2);
  expect(posted[1]?.id).toBe(2);
  expect(posted[1]?.error).toBe("잠시 뒤");
});
