import { afterEach, describe, expect, test, vi } from "vitest";
import { ApiRequestError } from "../api/http";
import type { EngineReply, EngineState } from "../feed/enginePort";
import { AccumulateAppBridge, type AccumulatePortChannel } from "./appBridge";

const limited = () =>
  new ApiRequestError("rate_limited", "한도 초과", {
    reason: "rate_limited",
    retryAt: Math.ceil(Date.now() / 1000) + 1,
  });

function createPort() {
  const sent: unknown[] = [];
  let listener: { state: (s: EngineState) => void; reply: (r: EngineReply) => void } | null = null;
  const port: AccumulatePortChannel = {
    request: (msg) => { sent.push(msg); return sent.length; },
    subscribe: (l) => {
      listener = l as typeof listener;
      return () => { listener = null; };
    },
  };
  return { port, sent, setState: (s: EngineState) => listener?.state(s) };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("AccumulateAppBridge 429 retry", () => {
  test("retries refreshRules after 429, stops after 3 consecutive 429s, and aborts when not ready or stopped", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const { port, sent, setState } = createPort();
    let calls = 0;
    const bridge = new AccumulateAppBridge(port, {
      fetchRules: async () => {
        calls += 1;
        if (calls === 1) throw limited();
        return [];
      },
      readMarketClosedToday: () => false,
      readCalendar: () => ({ closedDays: [], openOverrides: [] }),
      setTimer: () => 1,
      clearTimer: () => {},
    });
    bridge.start();
    setState("ready");
    await Promise.resolve();
    expect(calls).toBe(1);
    expect(sent.filter((m) => (m as { action?: string }).action === "sync_rules")).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(3_500);
    expect(calls).toBe(2);
    expect(sent.filter((m) => (m as { action?: string }).action === "sync_rules")).toHaveLength(1);
    bridge.stop();

    const p2 = createPort();
    let failCalls = 0;
    const b2 = new AccumulateAppBridge(p2.port, {
      fetchRules: async () => {
        failCalls += 1;
        throw limited();
      },
      readMarketClosedToday: () => false,
      readCalendar: () => ({ closedDays: [], openOverrides: [] }),
      setTimer: () => 1,
      clearTimer: () => {},
    });
    b2.start();
    p2.setState("ready");
    for (let i = 0; i < 3; i += 1) await vi.advanceTimersByTimeAsync(3_500);
    expect(failCalls).toBe(3);
    expect(p2.sent.filter((m) => (m as { action?: string }).action === "sync_rules")).toHaveLength(0);
    b2.stop();

    const p3 = createPort();
    let abortCalls = 0;
    const b3 = new AccumulateAppBridge(p3.port, {
      fetchRules: async () => {
        abortCalls += 1;
        throw limited();
      },
      readMarketClosedToday: () => false,
      readCalendar: () => ({ closedDays: [], openOverrides: [] }),
      setTimer: () => 1,
      clearTimer: () => {},
    });
    b3.start();
    p3.setState("ready");
    await Promise.resolve();
    p3.setState("off");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(abortCalls).toBe(1);
    b3.stop();
  });
});
