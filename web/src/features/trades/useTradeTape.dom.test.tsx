// @vitest-environment happy-dom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import * as http from "../../api/http";
import { ApiRequestError } from "../../api/http";
import type { TradePrint } from "../../api/generated/TradePrint";
import type { TradeTape } from "../../api/generated/TradeTape";
import type { TradeTapeOlder } from "../../api/generated/TradeTapeOlder";
import type { TapeView } from "../../feed/tradeTape";
import { deferred, fakeFeedSocket } from "../../test/fakeFeedSocket";
import { type TradeTapeOptions, useTradeTape } from "./useTradeTape";

const KST_0900 = Date.parse("2026-12-15T09:00:00+09:00") / 1000;

const limited = () =>
  new ApiRequestError("rate_limited", "한도 초과", {
    reason: "rate_limited",
    retryAt: Math.ceil(Date.now() / 1000) + 1,
  });

const print = (second: number, price = 70_000, quantity = 10): TradePrint => ({
  time: `09:00:${String(second).padStart(2, "0")}`,
  price,
  quantity,
  exchange: "krx",
});

const tapeBody = (trades: TradePrint[], more?: { nextUntilSec: number; nextCursor: string }): TradeTape => ({ symbol: "005930", venue: "combined", trades, skippedRows: 0, ...more });

const olderBody = (trades: TradePrint[], nextUntilSec: number | null, nextCursor?: string): TradeTapeOlder => ({
  symbol: "005930",
  venue: "combined",
  coverage: "collected",
  trades,
  nextUntilSec,
  gaps: [],
  ...(nextCursor === undefined ? {} : { nextCursor }),
});

const liveTrades = (second: number, price = 70_100) => ({
  type: "feed_trades" as const,
  sub: "s",
  seq: second,
  trades: [{ t: KST_0900 + second, price, qty: 5, venue: "krx" as const, strength: 120 }],
});

const isCollectedOnly = (path: string) => path.includes("collectedOnly=1");
const isOlder = (path: string) => path.includes("/trades/older") && !isCollectedOnly(path);

function routeJson(route: (path: string) => Promise<unknown> | unknown) {
  const paths: string[] = [];
  vi.spyOn(http, "getJson").mockImplementation(async (path: string) => {
    paths.push(path);
    return (await route(path)) as never;
  });
  return paths;
}

function renderTape(options: TradeTapeOptions) {
  return renderHook((props: TradeTapeOptions) => useTradeTape("005930", "combined", props), { initialProps: options });
}

const prices = (view: TapeView) => view.entries.map((entry) => (entry.kind === "trade" ? entry.price : null));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test("당일 체결을 받은 뒤 들어온 실시간 체결은 맨 위에 붙는다", async () => {
  routeJson(() => tapeBody([print(3, 70_000), print(1, 69_900)]));
  const feed = fakeFeedSocket();
  const { result } = renderTape({ socket: feed.socket });
  await waitFor(() => expect(result.current.historyDone).toBe(true));
  expect(result.current.history).toBe("ready");
  expect(feed.openRequests()).toEqual([{ symbol: "005930", kind: "trades", venue: "combined" }]);

  act(() => feed.emit(liveTrades(5)));
  await waitFor(() => expect(prices(result.current.view)).toEqual([70_100, 70_000, 69_900]));
});

test("당일 체결보다 먼저 온 실시간 체결은 남고 그 시각 이후의 조회 행은 버린다", async () => {
  const history = deferred<TradeTape>();
  routeJson(() => history.promise);
  const feed = fakeFeedSocket();
  const { result } = renderTape({ socket: feed.socket });

  act(() => feed.emit(liveTrades(5)));
  await waitFor(() => expect(prices(result.current.view)).toEqual([70_100]));
  expect(result.current.history).toBe("loading");

  await act(async () => history.resolve(tapeBody([print(6, 69_000), print(1, 69_900)])));
  await waitFor(() => expect(prices(result.current.view)).toEqual([70_100, 69_900]));
});

test("실시간 구독이 거절되면 사유를 알리고 다시 구독되면 지운다", async () => {
  routeJson(() => tapeBody([]));
  const feed = fakeFeedSocket();
  const { result } = renderTape({ socket: feed.socket });

  act(() => feed.emit({ type: "sub_error", sub: "s", code: "realtime_limit" }));
  expect(result.current.rejected).toBe("realtime_limit");
  act(() => feed.emit({ type: "feed_subscribed", sub: "s", kind: "trades" }));
  expect(result.current.rejected).toBeNull();
});

test("다시 보이면 당일 체결을 새로 받는 동안 이전 목록을 유지하고 받은 뒤 새 목록으로 바꾼다", async () => {
  let history = deferred<TradeTape>();
  history.resolve(tapeBody([print(1, 69_900)]));
  routeJson(() => history.promise);
  const feed = fakeFeedSocket();
  const { result, rerender } = renderTape({ socket: feed.socket, active: true });
  await waitFor(() => expect(prices(result.current.view)).toEqual([69_900]));

  rerender({ socket: feed.socket, active: false });
  expect(feed.openRequests()).toEqual([]);
  act(() => feed.emit({ type: "sub_error", sub: "s", code: "realtime_limit" }));

  history = deferred<TradeTape>();
  rerender({ socket: feed.socket, active: true });
  expect(feed.subscribeCount()).toBe(2);
  expect(result.current.history).toBe("loading");
  expect(result.current.rejected).toBeNull();
  expect(prices(result.current.view)).toEqual([69_900]);

  await act(async () => history.resolve(tapeBody([print(4, 70_200), print(1, 69_900)])));
  await waitFor(() => expect(prices(result.current.view)).toEqual([70_200, 69_900]));
  expect(result.current.history).toBe("ready");
});

test("보이는 행이 원하는 수보다 적으면 이전 묶음을 이어 받고 하루 시작에 닿으면 멈춘다", async () => {
  const paths = routeJson((path) => {
    if (isCollectedOnly(path)) return olderBody([], null);
    if (isOlder(path)) {
      return path.includes("cursor=c2") ? olderBody([print(0, 69_500)], null) : olderBody([print(1, 69_600)], 32_400, "c2");
    }
    return tapeBody([print(3, 70_000)], { nextUntilSec: 32_402, nextCursor: "c1" });
  });
  const feed = fakeFeedSocket();
  const { result } = renderTape({ socket: feed.socket, olderRows: 10 });

  await waitFor(() => expect(result.current.view.bottom.kind).toBe("start-of-day"));
  const older = paths.filter(isOlder);
  expect(older).toHaveLength(2);
  expect(older[0]).toContain("cursor=c1");
  expect(older[0]).toContain("minWon=0");
  expect(older[1]).toContain("cursor=c2");
  expect(prices(result.current.view)).toEqual([70_000, 69_600, 69_500]);
});

test("수집 체결을 먼저 보이고 첫 쪽이 오면 온전한 초만 바꿔 빠지거나 겹치는 행이 없다", async () => {
  const broker = deferred<TradeTape>();
  const paths = routeJson((path) => {
    if (isCollectedOnly(path)) return olderBody([print(5, 70_050), print(4, 70_040), print(4, 70_041), print(3, 70_030)], 32_402);
    if (path.includes("/trades/older")) return olderBody([], null);
    return broker.promise;
  });
  const { result } = renderTape({ socket: fakeFeedSocket().socket, olderRows: 2 });
  await waitFor(() => expect(prices(result.current.view)).toEqual([70_050, 70_040, 70_041, 70_030]));
  expect(result.current.history).toBe("ready");
  expect(result.current.historyDone).toBe(false);

  await act(async () => broker.resolve(tapeBody([print(6, 70_060), print(5, 70_050), print(5, 70_051), print(4, 70_040)], { nextUntilSec: 32_404, nextCursor: "c1" })));
  await waitFor(() => expect(prices(result.current.view)).toEqual([70_060, 70_050, 70_051, 70_040, 70_041, 70_030]));
  expect(result.current.historyDone).toBe(true);
  expect(paths.filter(isCollectedOnly)).toHaveLength(1);
});

test("수집 체결이 첫 쪽에 닿지 못하면 버리고 첫 쪽부터 다시 이어 받는다", async () => {
  const broker = deferred<TradeTape>();
  const paths = routeJson((path) => {
    if (isCollectedOnly(path)) return olderBody([print(1, 69_010)], null);
    if (path.includes("/trades/older")) return olderBody([print(3, 70_030), print(1, 69_010)], null);
    return broker.promise;
  });
  const { result } = renderTape({ socket: fakeFeedSocket().socket, olderRows: 10 });
  await waitFor(() => expect(prices(result.current.view)).toEqual([69_010]));

  await act(async () => broker.resolve(tapeBody([print(9, 70_090), print(8, 70_080)], { nextUntilSec: 32_407, nextCursor: "c1" })));
  await waitFor(() => expect(prices(result.current.view)).toEqual([70_090, 70_080, 70_030, 69_010]));
  expect(paths.at(-1)).toContain("cursor=c1");
});

test("원하는 행 수가 없으면 이전 묶음을 받지 않고, 최소 금액을 올려 보이는 행이 줄면 그 금액으로 이전 묶음을 받는다", async () => {
  const paths = routeJson((path) => {
    if (path.includes("/trades/older")) return olderBody([], null);
    return tapeBody([print(5, 70_000, 1_000), print(4, 70_000), print(3, 70_000)], { nextUntilSec: 32_402, nextCursor: "c1" });
  });
  const feed = fakeFeedSocket();
  const { result, rerender } = renderTape({ socket: feed.socket, olderRows: 2 });
  await waitFor(() => expect(result.current.historyDone).toBe(true));
  expect(paths.some(isOlder)).toBe(false);

  rerender({ socket: feed.socket, olderRows: 2, minWon: 10_000_000 });
  await waitFor(() => expect(paths.filter(isOlder)).toHaveLength(1));
  expect(paths.find(isOlder)).toContain("minWon=10000000");
});

test("당일 체결은 한 쪽만 요청해 429 뒤 다시 받고, 세 번 연속 429면 실패로 둔다", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const urls: string[] = [];
  vi.spyOn(http, "getJson").mockImplementation(async (path: string) => {
    urls.push(path);
    if (urls.length === 1) throw limited();
    return tapeBody([]) as never;
  });
  const first = renderTape({ socket: fakeFeedSocket().socket });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(3_500);
  });
  expect(urls).toHaveLength(2);
  expect(urls.every((url) => url.includes("pages=1"))).toBe(true);
  expect(first.result.current.history).toBe("ready");
  expect(first.result.current.historyDone).toBe(true);
  first.unmount();

  let calls = 0;
  vi.spyOn(http, "getJson").mockImplementation(async () => {
    calls += 1;
    throw limited();
  });
  const second = renderTape({ socket: fakeFeedSocket().socket });
  for (let i = 0; i < 3; i += 1) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_500);
    });
  }
  expect(calls).toBe(3);
  expect(second.result.current.history).toBe("failed");
});

test("이전 묶음은 429 뒤 다시 받고, 세 번 연속 429면 실패로 두었다가 다시 시도로 이어 받는다", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  let olderCalls = 0;
  let olderFails = 3;
  vi.spyOn(http, "getJson").mockImplementation(async (path: string) => {
    if (isCollectedOnly(path)) return olderBody([], null) as never;
    if (!isOlder(path)) return tapeBody([print(3)], { nextUntilSec: 32_402, nextCursor: "c1" }) as never;
    olderCalls += 1;
    if (olderFails > 0) {
      olderFails -= 1;
      throw limited();
    }
    return olderBody([print(1, 69_000)], null) as never;
  });
  const { result } = renderTape({ socket: fakeFeedSocket().socket, olderRows: 10 });
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_500);
    });
  }
  expect(olderCalls).toBe(3);
  expect(result.current.view.bottom.kind).toBe("failed");

  act(() => result.current.retryOlder());
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100);
  });
  expect(olderCalls).toBe(4);
  expect(result.current.view.bottom.kind).toBe("start-of-day");
  expect(prices(result.current.view)).toEqual([70_000, 69_000]);
});
