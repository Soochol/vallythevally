// @vitest-environment happy-dom
import type { ReactElement } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { FeedBook } from "../../api/generated/FeedBook";
import type { OrderBook } from "../../api/generated/OrderBook";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Venue } from "../../api/generated/Venue";
import type { FeedEvent, FeedRequest } from "../../feed/marketSocket";
import { marketSocket } from "../../stores/realtime";
import { createTestQueryClient, errorResponse, installMockWebSocket, jsonResponse, stubFetch } from "../../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { type BookFeed, useBookFeed } from "./useBookFeed";

const CODE: SymbolCode = "005930";

function makeSnapshot(base: number, totalAsk: number, totalBid: number, empty = false): OrderBook {
  return {
    symbol: CODE,
    asks: empty ? [] : Array.from({ length: 10 }, (_, i) => ({ price: base + 100 * (i + 1), quantity: 10 + i })),
    bids: empty ? [] : Array.from({ length: 10 }, (_, i) => ({ price: base - 100 * i, quantity: 20 + i })),
    totalAskQuantity: totalAsk,
    totalBidQuantity: totalBid,
    afterHoursAskQuantity: null,
    afterHoursBidQuantity: null,
    bookTime: null,
    expected: null,
  };
}

function makeLive(base: number, totalAsk: number, totalBid: number, t = 1): FeedBook {
  return {
    t,
    asks: Array.from({ length: 10 }, (_, i) => ({ price: base + 100 * (i + 1), qty: 10 + i })),
    bids: Array.from({ length: 10 }, (_, i) => ({ price: base - 100 * i, qty: 20 + i })),
    totalAskQty: totalAsk,
    totalBidQty: totalBid,
    expected: null,
  };
}

const emptyLive = (t: number, expected: FeedBook["expected"] = null): FeedBook => ({
  t,
  asks: Array<null>(10).fill(null),
  bids: Array<null>(10).fill(null),
  totalAskQty: 0,
  totalBidQty: 0,
  expected,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function flushFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
}

function mountWithQuery(ui: ReactElement) {
  installDomShims();
  const client = createTestQueryClient();
  const view = render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
  return {
    client,
    unmount: view.unmount,
    rerender: (next: ReactElement) => view.rerender(<QueryClientProvider client={client}>{next}</QueryClientProvider>),
  };
}

afterEach(() => {
  vi.useRealTimers();
  marketSocket.stop();
});

resetDomAfterEach();

test("초기 스냅샷 뒤 양쪽 빈 실시간 프레임이 와도 기준 10호가가 유지되어 이어진 구멍·수량 변경 프레임을 정상 보정한다", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const baseTime = Math.floor(Date.parse("2026-11-09T09:00:00+09:00") / 1000);
  vi.setSystemTime(baseTime * 1000);
  const socket = installMockWebSocket(marketSocket);
  stubFetch((call) => {
    if (call.pathname === `/api/symbols/${CODE}/order-book`) return jsonResponse(makeSnapshot(70_000, 145, 245));
    if (call.pathname === `/api/symbols/${CODE}/day-summary`) return jsonResponse({ symbol: CODE, price: 70_000, previousClose: 69_000, open: 69_900, high: 70_400, low: 69_400, volume: 100, t: baseTime });
    return undefined;
  });

  let latest!: BookFeed;
  function Probe({ enabled = true }: { enabled?: boolean }) {
    latest = useBookFeed(CODE, "combined", null, enabled);
    return null;
  }

  const { client, unmount } = mountWithQuery(<Probe />);
  await waitFor(() => expect(latest.book.phase).toBe("snapshot"));
  await waitFor(() => expect(socket.subsOf("book", CODE).length).toBeGreaterThan(0));
  const sub = socket.subsOf("book", CODE).at(-1)!;

  await act(async () => {
    socket.emit({ type: "feed_book", sub, book: emptyLive(baseTime + 100, { price: 70_000, qty: 300 }) });
    await flushFrame();
  });
  expect(latest.book.phase).not.toBe("empty");
  if (latest.book.phase === "empty") throw new Error("empty");
  expect(latest.book.view.asks).toHaveLength(10);
  expect(latest.book.view.expected).toEqual({ price: 70_000, qty: 300 });

  const holed = makeLive(70_000, 150, 245, baseTime + 101);
  holed.asks[0] = { price: 70_100, qty: 15 };
  holed.asks[3] = null;
  await act(async () => {
    socket.emit({ type: "feed_book", sub, book: holed });
    await flushFrame();
  });
  if (latest.book.phase !== "live") throw new Error("live");
  expect(latest.book.view.asks).toHaveLength(10);
  expect(latest.book.view.asks[0]!.change).toBe(5);
  expect(latest.book.view.asks[3]!.price).toBe(70_400);

  unmount();
  client.clear();
});

test("작업 영역 복귀 직후 양쪽 빈 실시간 프레임 뒤에 구멍·수량 변경 프레임이 와도 10호가와 증감을 유지한다", async () => {
  const socket = installMockWebSocket(marketSocket);
  const pendingResume = deferred<Response>();
  let orderBookCalls = 0;
  stubFetch((call) => {
    if (call.pathname === `/api/symbols/${CODE}/order-book`) {
      orderBookCalls += 1;
      return orderBookCalls === 1 ? jsonResponse(makeSnapshot(70_000, 145, 245)) : pendingResume.promise;
    }
    if (call.pathname === `/api/symbols/${CODE}/day-summary`) return jsonResponse({ symbol: CODE, price: 70_000, previousClose: 69_000, open: 69_900, high: 70_400, low: 69_400, volume: 100, t: 1 });
    return undefined;
  });

  let latest!: BookFeed;
  function Probe({ enabled }: { enabled: boolean }) {
    latest = useBookFeed(CODE, "combined", null, enabled);
    return null;
  }

  const { client, rerender, unmount } = mountWithQuery(<Probe enabled />);
  await waitFor(() => expect(socket.subsOf("book", CODE).length).toBeGreaterThan(0));
  const sub1 = socket.subsOf("book", CODE).at(-1)!;
  await act(async () => {
    socket.emit({ type: "feed_book", sub: sub1, book: makeLive(70_000, 145, 245, 10) });
    await flushFrame();
  });
  expect(latest.book.phase).toBe("live");

  rerender(<Probe enabled={false} />);
  rerender(<Probe enabled />);
  await waitFor(() => expect(socket.subsOf("book", CODE).length).toBeGreaterThan(1));
  const sub2 = socket.subsOf("book", CODE).at(-1)!;

  await act(async () => {
    socket.emit({ type: "feed_book", sub: sub2, book: emptyLive(20) });
    await flushFrame();
  });
  const holed = makeLive(70_000, 150, 245, 21);
  holed.asks[0] = { price: 70_100, qty: 15 };
  holed.asks[3] = null;
  await act(async () => {
    socket.emit({ type: "feed_book", sub: sub2, book: holed });
    await flushFrame();
  });
  if (latest.book.phase !== "live") throw new Error("live");
  expect(latest.book.view.asks).toHaveLength(10);
  expect(latest.book.view.asks[0]!.change).toBe(5);
  expect(latest.book.view.asks[3]!.price).toBe(70_400);

  pendingResume.resolve(jsonResponse(makeSnapshot(70_000, 145, 245)));
  unmount();
  client.clear();
});

test("복귀 뒤 양쪽 빈 실시간 프레임이 먼저 와도 직후 도착하는 새 세션 유효 스냅샷을 정상 반영한다", async () => {
  const socket = installMockWebSocket(marketSocket);
  const nxtSnapshot = deferred<Response>();
  let orderBookCalls = 0;
  stubFetch((call) => {
    if (call.pathname === `/api/symbols/${CODE}/order-book`) {
      orderBookCalls += 1;
      return orderBookCalls === 1 ? jsonResponse(makeSnapshot(70_000, 145, 245)) : nxtSnapshot.promise;
    }
    if (call.pathname === `/api/symbols/${CODE}/day-summary`) return jsonResponse({ symbol: CODE, price: 70_000, previousClose: 69_000, open: 69_900, high: 70_400, low: 69_400, volume: 100, t: 1 });
    return undefined;
  });

  let latest!: BookFeed;
  function Probe({ enabled }: { enabled: boolean }) {
    latest = useBookFeed(CODE, "combined", null, enabled);
    return null;
  }

  const { client, rerender, unmount } = mountWithQuery(<Probe enabled />);
  await waitFor(() => expect(socket.subsOf("book", CODE).length).toBeGreaterThan(0));
  const sub1 = socket.subsOf("book", CODE).at(-1)!;
  await act(async () => {
    socket.emit({ type: "feed_book", sub: sub1, book: makeLive(70_000, 145, 245, 10) });
    await flushFrame();
  });

  rerender(<Probe enabled={false} />);
  rerender(<Probe enabled />);
  await waitFor(() => expect(socket.subsOf("book", CODE).length).toBeGreaterThan(1));
  const sub2 = socket.subsOf("book", CODE).at(-1)!;

  await act(async () => {
    socket.emit({ type: "feed_book", sub: sub2, book: emptyLive(30) });
    await flushFrame();
  });

  await act(async () => {
    nxtSnapshot.resolve(jsonResponse(makeSnapshot(70_200, 545, 645)));
    await flushFrame();
  });

  await waitFor(() => {
    expect(latest.book.phase).toBe("snapshot");
    if (latest.book.phase !== "snapshot") return;
    expect(latest.book.view.totalAsk).toBe(545);
    expect(latest.book.view.totalBid).toBe(645);
    expect(latest.book.view.asks[0]!.price).toBe(70_300);
  });

  unmount();
  client.clear();
});

test("빈 스냅샷 유지 중 무관한 리렌더에서 book 참조를 유지하고 스냅샷 오류 뒤 빈 재시도에서는 오류 전 호가가 되살아나지 않는다", async () => {
  const socket = installMockWebSocket(marketSocket);
  let mode: "full" | "empty" | "error" = "full";
  stubFetch((call) => {
    if (call.pathname === `/api/symbols/${CODE}/order-book`) {
      if (mode === "error") return errorResponse("호가 조회 실패", { code: "internal", status: 503 });
      return jsonResponse(mode === "full" ? makeSnapshot(70_000, 145, 245) : makeSnapshot(70_000, 0, 0, true));
    }
    if (call.pathname === `/api/symbols/${CODE}/day-summary`) return jsonResponse({ symbol: CODE, price: 70_000, previousClose: 69_000, open: 69_900, high: 70_400, low: 69_400, volume: 100, t: 1 });
    return undefined;
  });

  let latest!: BookFeed;
  function Probe({ tick, venue = "combined" }: { tick: number; venue?: Venue }) {
    latest = useBookFeed(CODE, venue, tick > 0 ? { price: 70_000, t: tick } : null, true);
    return null;
  }

  const { client, rerender, unmount } = mountWithQuery(<Probe tick={0} />);
  await waitFor(() => expect(latest.book.phase).toBe("snapshot"));
  await waitFor(() => expect(socket.subsOf("book", CODE).length).toBeGreaterThan(0));

  mode = "empty";
  await act(async () => {
    latest.retry();
    await flushFrame();
  });
  await waitFor(() => {
    expect(latest.book.phase).toBe("snapshot");
    if (latest.book.phase !== "snapshot") return;
    expect(latest.book.view.asks).toHaveLength(10);
  });

  const beforeTick = latest.book;
  rerender(<Probe tick={1} />);
  expect(latest.book).toBe(beforeTick);
  rerender(<Probe tick={2} />);
  expect(latest.book).toBe(beforeTick);

  mode = "error";
  await act(async () => {
    latest.retry();
    await flushFrame();
  });
  await waitFor(() => {
    expect(latest.snapshotFailed).toBe(true);
    expect(latest.book.phase).toBe("empty");
  });

  mode = "empty";
  await act(async () => {
    latest.retry();
    await flushFrame();
  });
  await waitFor(() => {
    expect(latest.snapshotFailed).toBe(false);
    expect(latest.book.phase).toBe("snapshot");
    if (latest.book.phase !== "snapshot") return;
    expect(latest.book.view.asks).toHaveLength(0);
    expect(latest.book.view.bids).toHaveLength(0);
  });

  unmount();
  client.clear();
});

test("useBookFeed는 connection_limit 끊김 뒤 sub_error를 받으면 downReason과 끊김 상태를 비운다", async () => {
  let deliver: ((event: FeedEvent) => void) | null = null;
  let subId = "";
  marketSocket.routeFeeds({
    handles: (request) => request.kind === "book",
    subscribe: (_request, sub, handler) => {
      subId = sub;
      deliver = handler;
      return () => {
        deliver = null;
      };
    },
  });
  marketSocket.serveWithoutSocket(1);
  stubFetch((call) => {
    if (call.pathname === `/api/symbols/${CODE}/order-book`) return jsonResponse(makeSnapshot(70_000, 0, 0, true));
    if (call.pathname === `/api/symbols/${CODE}/day-summary`) return jsonResponse({ symbol: CODE, price: 70_000, previousClose: 69_000, open: 69_900, high: 70_400, low: 69_400, volume: 100, t: 1 });
    return undefined;
  });

  let latest!: BookFeed;
  function Probe() {
    latest = useBookFeed(CODE, "combined", null, true);
    return null;
  }

  const { client, unmount } = mountWithQuery(<Probe />);
  await waitFor(() => expect(deliver).not.toBeNull());

  await act(async () => {
    deliver!({ type: "feed_link", sub: subId, live: false, at: 1, reason: "connection_limit" });
    await flushFrame();
  });
  expect(latest.connected).toBe(false);

  await act(async () => {
    deliver!({ type: "sub_error", sub: subId, code: "realtime_limit" });
    await flushFrame();
  });
  expect(latest.rejected).toBe("realtime_limit");
  expect(latest.connected).toBe(true);

  unmount();
  marketSocket.routeFeeds(null);
  client.clear();
});

test("useBookFeed는 한가할 때 첫 호가를 rAF 대기 없이 반영하고 같은 프레임 안 연속 갱신은 다음 rAF에 한 번으로 접는다", async () => {
  const socket = installMockWebSocket(marketSocket);
  stubFetch((call) => {
    if (call.pathname === `/api/symbols/${CODE}/order-book`) return jsonResponse(makeSnapshot(70_000, 145, 245));
    if (call.pathname === `/api/symbols/${CODE}/day-summary`) return jsonResponse({ symbol: CODE, price: 70_000, previousClose: 69_000, open: 69_900, high: 70_400, low: 69_400, volume: 100, t: 1 });
    return undefined;
  });

  const frames = new Map<number, FrameRequestCallback>();
  let nextFrame = 1;
  const origRaf = globalThis.requestAnimationFrame;
  const origCancel = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
    const id = nextFrame++;
    frames.set(id, cb);
    return id;
  };
  globalThis.cancelAnimationFrame = (id: number) => {
    frames.delete(id);
  };

  let latest!: BookFeed;
  let renders = 0;
  function Probe() {
    renders += 1;
    latest = useBookFeed(CODE, "combined", null, true);
    return null;
  }

  try {
    const { client, unmount } = mountWithQuery(<Probe />);
    await waitFor(() => expect(latest.book.phase).toBe("snapshot"));
    await waitFor(() => expect(socket.subsOf("book", CODE).length).toBeGreaterThan(0));
    const sub = socket.subsOf("book", CODE).at(-1)!;
    renders = 0;

    await act(async () => {
      socket.emit({ type: "feed_book", sub, book: makeLive(70_000, 200, 245, 10) });
      await Promise.resolve();
    });
    expect(latest.book.phase).toBe("live");
    if (latest.book.phase !== "live") throw new Error("live");
    expect(latest.book.view.totalAsk).toBe(200);
    expect(renders).toBe(1);

    await act(async () => {
      socket.emit({ type: "feed_book", sub, book: makeLive(70_000, 201, 245, 11) });
      socket.emit({ type: "feed_book", sub, book: makeLive(70_000, 202, 245, 12) });
      socket.emit({ type: "feed_book", sub, book: makeLive(70_000, 203, 245, 13) });
      await Promise.resolve();
    });
    expect(renders).toBe(1);
    expect(latest.book.view.totalAsk).toBe(200);

    await act(async () => {
      const pending = [...frames.values()];
      frames.clear();
      for (const cb of pending) cb(16.7);
      await Promise.resolve();
    });
    expect(renders).toBe(2);
    expect(latest.book.view.totalAsk).toBe(203);

    unmount();
    client.clear();
  } finally {
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCancel;
  }
});

test.each([
  ["feed_book", (sub: string) => ({ type: "feed_book" as const, sub, book: makeLive(70_000, 145, 245, 10) }), true],
  ["feed_after_hours", (sub: string) => ({ type: "feed_after_hours" as const, sub, totals: { t: 11, askQty: 40, bidQty: 50 } }), false],
])("원천 교대 중 끊김 뒤 %s 프레임이 오면 연결 표시가 호가 프레임만 복귀시킨다", async (_type, resumed, reconnects) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse("2026-11-09T10:00:00+09:00"));
  const socket = installMockWebSocket(marketSocket);
  stubFetch((call) => {
    if (call.pathname === `/api/symbols/${CODE}/order-book`) return jsonResponse(makeSnapshot(70_000, 145, 245));
    if (call.pathname === `/api/symbols/${CODE}/day-summary`) return jsonResponse({ symbol: CODE, price: 70_000, previousClose: 69_000, open: 69_900, high: 70_400, low: 69_400, volume: 100, t: 1 });
    return undefined;
  });

  let latest!: BookFeed;
  function Probe() {
    latest = useBookFeed(CODE, "combined", null);
    return null;
  }

  const { client, unmount } = mountWithQuery(<Probe />);
  await waitFor(() => expect(socket.subsOf("book", CODE).length).toBeGreaterThan(0));
  const sub = socket.subsOf("book", CODE).at(-1)!;
  await act(async () => {
    socket.emit({ type: "feed_book", sub, book: makeLive(70_000, 145, 245, 10) });
    socket.emit({ type: "feed_link", sub, live: false, at: 2 });
    await flushFrame();
  });
  expect(latest.connected).toBe(false);

  await act(async () => {
    socket.emit(resumed(sub));
    await flushFrame();
  });
  expect(latest.connected).toBe(reconnects);
  if (!reconnects) expect(latest.afterHours?.totals).toEqual({ t: 11, askQty: 40, bidQty: 50 });

  unmount();
  client.clear();
});

test("숨긴 창을 다음 날 다시 열었을 때 첫 호가 프레임의 빈 단은 전날 잔량으로 채우지 않는다", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const day1 = Math.floor(Date.parse("2026-11-09T15:29:58+09:00") / 1000);
  const day2 = Math.floor(Date.parse("2026-11-10T09:00:01+09:00") / 1000);
  vi.setSystemTime(day1 * 1000);

  const socket = installMockWebSocket(marketSocket);
  const pendingResume = deferred<Response>();
  let orderBookCalls = 0;
  stubFetch((call) => {
    if (call.pathname === `/api/symbols/${CODE}/order-book`) {
      orderBookCalls += 1;
      return orderBookCalls === 1 ? jsonResponse(makeSnapshot(70_000, 145, 245)) : pendingResume.promise;
    }
    if (call.pathname === `/api/symbols/${CODE}/day-summary`) return jsonResponse({ symbol: CODE, price: 70_000, previousClose: 69_000, open: 69_900, high: 70_400, low: 69_400, volume: 100, t: day1 });
    return undefined;
  });

  let latest!: BookFeed;
  function Probe({ enabled }: { enabled: boolean }) {
    latest = useBookFeed(CODE, "combined", null, enabled);
    return null;
  }

  const { client, rerender, unmount } = mountWithQuery(<Probe enabled />);
  await waitFor(() => expect(socket.subsOf("book", CODE).length).toBeGreaterThan(0));
  const sub1 = socket.subsOf("book", CODE).at(-1)!;
  await act(async () => {
    socket.emit({ type: "feed_book", sub: sub1, book: makeLive(70_000, 145, 245, day1) });
    await flushFrame();
  });
  expect(latest.book.phase).toBe("live");

  rerender(<Probe enabled={false} />);
  vi.setSystemTime(day2 * 1000);
  rerender(<Probe enabled />);
  await waitFor(() => expect(socket.subsOf("book", CODE).length).toBeGreaterThan(1));
  const sub2 = socket.subsOf("book", CODE).at(-1)!;

  const day2Holed = makeLive(70_000, 150, 245, day2);
  day2Holed.asks[0] = { price: 70_100, qty: 15 };
  day2Holed.asks[3] = null;
  day2Holed.bids[5] = null;
  await act(async () => {
    socket.emit({ type: "feed_book", sub: sub2, book: day2Holed });
    await flushFrame();
  });
  if (latest.book.phase !== "live") throw new Error("live");
  expect(latest.book.view.asks).toHaveLength(9);
  expect(latest.book.view.asks.map((l) => l.price)).not.toContain(70_400);
  expect(latest.book.view.asks[0]!.change).toBe(0);
  expect(latest.book.view.bids).toHaveLength(9);
  expect(latest.book.view.bids.map((l) => l.price)).not.toContain(69_500);

  pendingResume.resolve(jsonResponse(makeSnapshot(70_000, 0, 0, true)));
  unmount();
  client.clear();
});

test("끊긴 동안 호가를 1초마다 이어받고, 3초 넘게 못 받으면 받지 못함을 알리며 화면은 비우지 않는다", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.setSystemTime(Date.parse("2026-11-09T10:00:00+09:00"));
  const socket = installMockWebSocket(marketSocket);
  let price = 70_000;
  let failing = false;
  let calls = 0;
  stubFetch((call) => {
    if (call.pathname === `/api/symbols/${CODE}/order-book`) {
      calls += 1;
      return failing ? jsonResponse({ error: { code: "internal", message: "실패" } }, 500) : jsonResponse(makeSnapshot(price, 145, 245));
    }
    if (call.pathname === `/api/symbols/${CODE}/day-summary`) return jsonResponse({ symbol: CODE, price: 70_000, previousClose: 69_000, open: 69_900, high: 70_400, low: 69_400, volume: 100, t: 1 });
    return undefined;
  });
  let latest!: BookFeed;
  function Probe() {
    latest = useBookFeed(CODE, "combined", null, true, { pollWhileCut: true });
    return null;
  }
  const firstBid = () => (latest.book.phase === "empty" ? null : latest.book.view.bids[0]!.price);
  const pass = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
  const { client, unmount } = mountWithQuery(<Probe />);
  await waitFor(() => expect(firstBid()).not.toBeNull());
  const opening = firstBid()!;
  await pass(3_000);
  expect(calls).toBe(1);

  const sub = socket.subsOf("book", CODE).at(-1)!;
  price = 71_000;
  await act(async () => socket.emit({ type: "feed_link", sub, live: false, at: 1 }));
  await pass(2_500);
  expect(calls).toBeGreaterThanOrEqual(2);
  expect(firstBid()).toBe(opening + 1_000);
  expect(latest.receiving).toBe(true);

  failing = true;
  await pass(5_000);
  expect(latest.receiving).toBe(false);
  expect(firstBid()).toBe(opening + 1_000);

  failing = false;
  await pass(1_500);
  expect(latest.receiving).toBe(true);

  await act(async () => socket.emit({ type: "feed_subscribed", sub, kind: "book" }));
  await pass(500);
  const settled = calls;
  await pass(3_000);
  expect(calls).toBe(settled);

  unmount();
  client.clear();
});

test.each([
  ["거래량이 없는 요약의 조회 시각은 그보다 이른 체결을 이기지 못한다", null, 0, 70_500],
  ["거래량이 0인 요약의 조회 시각도 그보다 이른 체결을 이기지 못한다", 0, 0, 70_500],
  ["거래량이 있는 요약의 체결 시각은 그보다 이른 체결을 이긴다", 100, 0, 70_400],
  ["거래량이 없는 오늘 요약은 어제 체결을 이긴다", null, 86_400, 70_400],
])("%s", async (_name, volume, tradeAge, expected) => {
  installMockWebSocket(marketSocket);
  const summaryAt = Date.parse("2026-11-09T09:01:00+09:00") / 1000;
  stubFetch((call) => {
    if (call.pathname === `/api/symbols/${CODE}/order-book`) return jsonResponse(makeSnapshot(70_000, 145, 245));
    if (call.pathname === `/api/symbols/${CODE}/day-summary`) return jsonResponse({ symbol: CODE, venue: "krx", price: 70_400, previousClose: 69_000, open: null, high: null, low: null, volume, t: summaryAt });
    return undefined;
  });
  let latest!: BookFeed;
  const trade = { price: 70_500, t: summaryAt - 1 - tradeAge };
  function Probe() {
    latest = useBookFeed(CODE, "krx", trade, true);
    return null;
  }
  const { unmount } = mountWithQuery(<Probe />);
  await waitFor(() => expect(latest.previousClose).toBe(69_000));
  expect(latest.lastPrice).toBe(expected);
  unmount();
});

test("고가를 넘는 체결이 오면 하루 요약을 다시 받기 전에도 시고저의 고가가 그 체결가로 바로 오른다", async () => {
  installMockWebSocket(marketSocket);
  const dayAt = 1_766_100_000;
  stubFetch((call) => {
    if (call.pathname === `/api/symbols/${CODE}/order-book`) return jsonResponse(makeSnapshot(70_000, 145, 245));
    if (call.pathname === `/api/symbols/${CODE}/day-summary`) return jsonResponse({ symbol: CODE, venue: "krx", price: 70_400, previousClose: 69_000, open: 69_900, high: 70_400, low: 69_400, volume: 100, t: dayAt });
    return undefined;
  });
  let latest!: BookFeed;
  function Probe({ trade }: { trade: { price: number; t: number } | null }) {
    latest = useBookFeed(CODE, "krx", trade, true);
    return null;
  }
  const { rerender, unmount } = mountWithQuery(<Probe trade={null} />);
  await waitFor(() => expect(latest.dayPrices.high).toBe(70_400));
  rerender(<Probe trade={{ price: 70_500, t: dayAt + 3 }} />);
  expect(latest.dayPrices).toEqual({ open: 69_900, high: 70_500, low: 69_400 });
  unmount();
});

test("useBookFeed는 NXT 가능 종목이면 subscribeFeed 요청에 nxtEnabled: true를 싣고 비NXT 종목이면 생략하며 로컬 WS에는 싣지 않는다", async () => {
  const seenRequests: FeedRequest[] = [];
  marketSocket.routeFeeds({
    handles: (request) => request.kind === "book",
    subscribe: (request) => {
      seenRequests.push(request);
      return () => {};
    },
  });
  marketSocket.serveWithoutSocket(1);

  let nxtEnabled = true;
  stubFetch((call) => {
    if (call.pathname === `/api/symbols/${CODE}`) {
      return jsonResponse({ code: CODE, name: "삼성전자", kind: "stock", market: "kospi", nxtEnabled });
    }
    if (call.pathname === `/api/symbols/${CODE}/order-book`) return jsonResponse(makeSnapshot(70_000, 0, 0, true));
    if (call.pathname === `/api/symbols/${CODE}/day-summary`) return jsonResponse({ symbol: CODE, price: 70_000, previousClose: 69_000, open: 69_900, high: 70_400, low: 69_400, volume: 100, t: 1 });
    return undefined;
  });

  function Probe({ code, venue, optionNxt }: { code: SymbolCode; venue: Venue; optionNxt?: boolean }) {
    useBookFeed(code, venue, null, true, optionNxt === undefined ? { summary: false } : { summary: false, nxtEnabled: optionNxt });
    return null;
  }

  const first = mountWithQuery(<Probe code={CODE} venue="nxt" />);
  await waitFor(() => expect(seenRequests.at(-1)).toEqual({ symbol: CODE, kind: "book", venue: "nxt", nxtEnabled: true }));
  first.unmount();
  first.client.clear();

  seenRequests.length = 0;
  const combined = mountWithQuery(<Probe code={CODE} venue="combined" />);
  await waitFor(() => expect(seenRequests).toHaveLength(1));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(seenRequests).toEqual([{ symbol: CODE, kind: "book", venue: "combined" }]);
  expect("nxtEnabled" in seenRequests[0]!).toBe(false);
  combined.unmount();
  combined.client.clear();

  seenRequests.length = 0;
  nxtEnabled = false;
  const second = mountWithQuery(<Probe code={CODE} venue="krx" />);
  await waitFor(() => expect(seenRequests).toHaveLength(1));
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(seenRequests).toEqual([{ symbol: CODE, kind: "book", venue: "krx" }]);
  expect("nxtEnabled" in seenRequests[0]!).toBe(false);
  second.unmount();
  second.client.clear();

  marketSocket.routeFeeds(null);
  const socket = installMockWebSocket(marketSocket);
  const third = mountWithQuery(<Probe code={CODE} venue="nxt" optionNxt />);
  await waitFor(() => expect(socket.subsOf("book", CODE).length).toBeGreaterThan(0));
  const subMsg = socket.sent.find((message) => message.type === "subscribe_feed" && message.kind === "book");
  expect(subMsg).toEqual({ type: "subscribe_feed", sub: expect.any(String), symbol: CODE, kind: "book", venue: "nxt" });
  expect(Object.prototype.hasOwnProperty.call(subMsg, "nxtEnabled")).toBe(false);
  third.unmount();
  third.client.clear();
});
