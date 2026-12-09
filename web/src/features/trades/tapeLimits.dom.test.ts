// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { FeedEvent } from "../../api/socket";
import { stubFetch } from "../../test/domHarness";
import { heldRowCount } from "./tape";
import { type TapeLimits, useTradeTape } from "./useTradeTape";

const DAY_START = Date.parse("2026-11-18T00:00:00+09:00") / 1000;
const HISTORY_ROWS = 50;
const NINE = 9 * 3600;
const clockOf = (second: number): string => [Math.floor(second / 3600), Math.floor((second % 3600) / 60), second % 60].map((part) => String(part).padStart(2, "0")).join(":");

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function setup(limits?: TapeLimits) {
  const fetched = stubFetch((call) => ({
    body: {
      symbol: "005930",
      venue: "combined",
      skippedRows: 0,
      trades: Array.from({ length: Number(call.url.searchParams.get("limit")) }, (_, i) => ({
        time: clockOf(NINE + Number(call.url.searchParams.get("limit")) - i),
        price: 70_000 + i,
        quantity: 1,
        exchange: "krx",
      })),
    },
  }));
  let deliver: (event: FeedEvent) => void = () => {};
  const socket = {
    subscribeFeed: (_request: unknown, handler: (event: FeedEvent) => void) => {
      deliver = handler;
      return () => {};
    },
  };
  const hook = renderHook(() => useTradeTape(socket as never, "005930", "combined", 1, true, 0, limits));
  const pushLive = async (count: number, from: number) => {
    await act(async () => {
      deliver({
        type: "feed_trades",
        sub: "s1",
        trades: Array.from({ length: count }, (_, i) => ({ t: DAY_START + 10 * 3600 + from + i, price: 71_000 + from + i, qty: 1, venue: "krx", strength: null })),
      } as FeedEvent);
    });
  };
  return { fetched, hook, pushLive };
}

test("체결 테이프는 처음 조회 건수를 limit에 싣고 보관 상한을 넘는 오래된 줄을 버린다", async () => {
  const { fetched, hook, pushLive } = setup({ historyRows: 30, retainRows: 20 });
  await waitFor(() => expect(hook.result.current.history).toBe("ready"));
  expect(fetched.calls[0]!.url.searchParams.get("limit")).toBe("30");
  expect(heldRowCount(hook.result.current.state)).toBe(20);
  await pushLive(15, 0);
  await waitFor(() => expect(hook.result.current.state.head).toHaveLength(15));
  expect(heldRowCount(hook.result.current.state)).toBe(20);
  await pushLive(15, 15);
  await waitFor(() => expect(hook.result.current.state.head).toHaveLength(20));
  expect(heldRowCount(hook.result.current.state)).toBe(20);
});

test("인자를 주지 않으면 limit 500으로 받고 상한 없이 쌓는다", async () => {
  const { fetched, hook, pushLive } = setup();
  await waitFor(() => expect(hook.result.current.history).toBe("ready"));
  expect(fetched.calls[0]!.url.searchParams.get("limit")).toBe("500");
  await pushLive(15, 0);
  await waitFor(() => expect(heldRowCount(hook.result.current.state)).toBeGreaterThan(HISTORY_ROWS));
});
