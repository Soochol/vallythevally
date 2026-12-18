// @vitest-environment happy-dom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import * as http from "../../api/http";
import { ApiRequestError } from "../../api/http";
import type { TradeTape } from "../../api/generated/TradeTape";
import type { TradeTapeOlder } from "../../api/generated/TradeTapeOlder";
import type { TapeAction } from "../../feed/tradeTape";
import { useOlderTrades } from "./useOlderTrades";
import { type HistoryStatus, useTradeTape } from "./useTradeTape";

const limited = () =>
  new ApiRequestError("rate_limited", "한도 초과", {
    reason: "rate_limited",
    retryAt: Math.ceil(Date.now() / 1000) + 1,
  });

const emptyTapeBody: TradeTape = { symbol: "005930", venue: "combined", trades: [], skippedRows: 0 };
const emptyOlderBody: TradeTapeOlder = { symbol: "005930", venue: "combined", coverage: "collected", trades: [], nextUntilSec: null, gaps: [] };
const noopSocket = { subscribeFeed: () => () => {} };

function TapeHarness({ onState, pages }: { readonly onState: (s: { history: HistoryStatus; historyDone: boolean; retry: () => void }) => void; readonly pages?: number }) {
  const result = useTradeTape(noopSocket, "005930", "combined", pages, true);
  onState({ history: result.history, historyDone: result.historyDone, retry: result.retry });
  return null;
}

function OlderHarness({ dispatch, onReady }: { readonly dispatch: (a: TapeAction) => void; readonly onReady: (fn: (until: number, floor: number) => void) => void }) {
  const load = useOlderTrades("005930", "combined", 0, true, dispatch);
  onReady(load);
  return null;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("useTradeTape and useOlderTrades 429 retry", () => {
  test("retries full trade history after 429 without retrying the 1-page preview, then fails after 3 consecutive 429s", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const urls: string[] = [];
    let fullCalls = 0;
    vi.spyOn(http, "getJson").mockImplementation(async (path: string) => {
      urls.push(path);
      if (path.includes("pages=1")) throw limited();
      fullCalls += 1;
      if (fullCalls === 1) throw limited();
      return emptyTapeBody;
    });

    const latest: { current: { history: HistoryStatus; historyDone: boolean; retry: () => void } | null } = { current: null };
    const first = render(<TapeHarness onState={(s) => { latest.current = s; }} />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(latest.current?.history).toBe("loading");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_500);
    });
    expect(urls.filter((u) => u.includes("pages=1"))).toHaveLength(1);
    expect(fullCalls).toBe(2);
    expect(latest.current?.history).toBe("ready");
    expect(latest.current?.historyDone).toBe(true);
    first.unmount();

    let pagedCalls = 0;
    vi.spyOn(http, "getJson").mockImplementation(async () => {
      pagedCalls += 1;
      throw limited();
    });
    const second = render(<TapeHarness pages={3} onState={(s) => { latest.current = s; }} />);
    for (let i = 0; i < 3; i += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_500);
      });
    }
    expect(pagedCalls).toBe(3);
    expect(latest.current?.history).toBe("failed");
    second.unmount();
  });

  test("useOlderTrades retries after 429 and dispatches older-failed after 3 consecutive 429s", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const actions: TapeAction[] = [];
    let load!: (until: number, floor: number) => void;
    let calls = 0;
    vi.spyOn(http, "getJson").mockImplementation(async () => {
      calls += 1;
      if (calls === 1) throw limited();
      return emptyOlderBody;
    });
    const first = render(<OlderHarness dispatch={(a) => actions.push(a)} onReady={(fn) => { load = fn; }} />);
    act(() => load(32_400, 0));
    await act(async () => {
      await Promise.resolve();
    });
    expect(actions.map((a) => a.type)).toEqual(["older-start"]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_500);
    });
    expect(calls).toBe(2);
    expect(actions.map((a) => a.type)).toEqual(["older-start", "older"]);
    first.unmount();

    const failActions: TapeAction[] = [];
    let failCalls = 0;
    vi.spyOn(http, "getJson").mockImplementation(async () => {
      failCalls += 1;
      throw limited();
    });
    const second = render(<OlderHarness dispatch={(a) => failActions.push(a)} onReady={(fn) => { load = fn; }} />);
    act(() => load(32_400, 0));
    for (let i = 0; i < 3; i += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_500);
      });
    }
    expect(failCalls).toBe(3);
    expect(failActions.map((a) => a.type)).toEqual(["older-start", "older-failed"]);
    second.unmount();
  });
});
