// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as http from "../../api/http";
import { ApiRequestError } from "../../api/http";
import type { FeedProgramRow } from "../../api/generated/FeedProgramRow";
import type { ProgramTradePoint } from "../../api/generated/ProgramTradePoint";
import type { ProgramTradeTimeline } from "../../api/generated/ProgramTradeTimeline";
import { serverNow, useServerClock } from "../../api/serverClock";
import { createTestQueryClient } from "../../test/domHarness";
import { deferred, fakeFeedSocket } from "../../test/fakeFeedSocket";
import type { ProgramLine } from "./program";
import { type ProgramTapeOptions, useProgramTape } from "./useProgramTape";

const TODAY = "20261215";
const at = (clock: string) => Date.parse(`2026-12-15T${clock}+09:00`) / 1000;

const point = (time: string, netQuantity: number): ProgramTradePoint => ({ time, price: 70_000, buyQuantity: netQuantity, sellQuantity: 0, netQuantity, buyAmount: 0, sellAmount: 0, netAmount: netQuantity * 70_000 });

const timeline = (points: ProgramTradePoint[], extra: Partial<ProgramTradeTimeline> = {}): ProgramTradeTimeline => ({ symbol: "005930", points, skippedRows: 0, date: TODAY, ...extra });

const liveRow = (clock: string, netQty: number, netQtyChange: number): FeedProgramRow => ({ t: at(clock), price: 70_100, sellQty: 0, sellAmount: 0, buyQty: netQty, buyAmount: 0, netQty, netQtyChange, netAmount: netQty, netAmountChange: netQtyChange });

const programFrame = (row: FeedProgramRow) => ({ type: "feed_program" as const, sub: "s", row });

const times = (lines: readonly ProgramLine[]) => lines.map((line) => (line.kind === "row" ? `${line.row.source}:${line.row.time}` : `gap:${line.time}`));

function routeJson(route: (path: string) => Promise<unknown> | unknown) {
  const paths: string[] = [];
  vi.spyOn(http, "getJson").mockImplementation(async (path: string) => {
    paths.push(path);
    return (await route(path)) as never;
  });
  return { paths, historyCalls: () => paths.filter((path) => !path.includes("cursor=")).length };
}

function renderTape(options: ProgramTapeOptions) {
  const client = createTestQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return renderHook((props: ProgramTapeOptions) => useProgramTape("005930", props), { initialProps: options, wrapper });
}

beforeEach(() => {
  useServerClock.setState({ serverTimeOrigin: Date.parse("2026-12-15T10:00:00+09:00") - performance.now() });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  useServerClock.setState({ serverTimeOrigin: null });
});

test("오늘 조회 뒤 실시간 행이 오면 첫 실시간 시각 이후 조회 행은 버리고 실시간 행을 잇는다", async () => {
  routeJson(() => timeline([point("09:00:00", 10), point("09:03:00", 30), point("09:05:00", 40)]));
  const feed = fakeFeedSocket();
  const { result } = renderTape({ active: true, socket: feed.socket });
  await waitFor(() => expect(result.current.status).toBe("ready"));
  expect(feed.openRequests()).toEqual([{ symbol: "005930", kind: "program" }]);
  expect(result.current.latest?.netQty).toBe(40);

  act(() => feed.emit(programFrame(liveRow("09:05:00", 50, 20))));
  await waitFor(() => expect(times(result.current.lines)).toEqual(["history:09:00:00", "history:09:03:00", "live:09:05:00"]));
  expect(result.current.latest?.netQty).toBe(50);
  expect(result.current.trend).toEqual([10, 30, 50]);
});

test("조회보다 먼저 온 실시간 행은 바로 보이고, 조회가 실시간보다 최신이면 조회를 보인다", async () => {
  const history = deferred<ProgramTradeTimeline>();
  routeJson(() => history.promise);
  const feed = fakeFeedSocket();
  const { result } = renderTape({ active: true, socket: feed.socket });
  expect(result.current.status).toBe("loading");

  act(() => feed.emit(programFrame(liveRow("09:05:00", 50, 20))));
  await waitFor(() => expect(result.current.status).toBe("ready"));
  expect(times(result.current.lines)).toEqual(["live:09:05:00"]);

  await act(async () => history.resolve(timeline([point("09:00:00", 10), point("09:05:00", 50), point("09:06:00", 70)])));
  await waitFor(() => expect(result.current.latest?.netQty).toBe(70));
  expect(times(result.current.lines)).toEqual(["history:09:00:00", "history:09:05:00", "history:09:06:00"]);
});

test("조회가 비고 실시간 행도 없으면 빈 상태이고, 조회가 실패하면 실패 상태에서 다시 받는다", async () => {
  let fail = true;
  routeJson(() => {
    if (fail) throw new ApiRequestError("network", "끊김", { reason: null, retryAt: null });
    return timeline([]);
  });
  const { result } = renderTape({ active: true, socket: fakeFeedSocket().socket });
  await waitFor(() => expect(result.current.status).toBe("failed"));
  fail = false;
  act(() => result.current.retry());
  await waitFor(() => expect(result.current.status).toBe("empty"));
});

test("실시간 구독이 거절되면 사유를 알리고 다시 구독되면 지운다", async () => {
  routeJson(() => timeline([]));
  const feed = fakeFeedSocket();
  const { result } = renderTape({ active: true, socket: feed.socket });
  act(() => feed.emit({ type: "sub_error", sub: "s", code: "kiwoom_unavailable" }));
  expect(result.current.rejected).toBe("kiwoom_unavailable");
  act(() => feed.emit({ type: "resync", at: at("09:10:00"), missed: false, cause: "socket_close" }));
  expect(result.current.rejected).toBeNull();
});

test("다시 보이면 조회를 새로 받는 동안 이전 값을 유지하고 받은 뒤 새 조회로 바꾼다", async () => {
  let history = deferred<ProgramTradeTimeline>();
  history.resolve(timeline([point("09:00:00", 10)]));
  const route = routeJson(() => history.promise);
  const feed = fakeFeedSocket();
  const { result, rerender } = renderTape({ active: true, socket: feed.socket });
  await waitFor(() => expect(result.current.status).toBe("ready"));
  act(() => feed.emit(programFrame(liveRow("09:05:00", 50, 40))));
  await waitFor(() => expect(result.current.latest?.netQty).toBe(50));

  rerender({ active: false, socket: feed.socket });
  expect(feed.openRequests()).toEqual([]);
  act(() => feed.emit({ type: "sub_error", sub: "s", code: "realtime_limit" }));

  history = deferred<ProgramTradeTimeline>();
  rerender({ active: true, socket: feed.socket });
  expect(feed.subscribeCount()).toBe(2);
  expect(result.current.rejected).toBeNull();
  await waitFor(() => expect(route.historyCalls()).toBe(2));
  expect(result.current.latest?.netQty).toBe(50);

  await act(async () => history.resolve(timeline([point("09:00:00", 10), point("09:20:00", 90)])));
  await waitFor(() => expect(result.current.latest?.netQty).toBe(90));
  expect(times(result.current.lines)).toEqual(["history:09:00:00", "history:09:20:00"]);
});

test("지난 날 조회를 보이다가, 오늘 실시간 행이 오면 지난 날 행을 버리고 조회를 다시 받는다", async () => {
  const route = routeJson(() => timeline([point("15:20:00", 10), point("15:30:00", 30)], { date: "20261214" }));
  const feed = fakeFeedSocket();
  const { result } = renderTape({ active: true, socket: feed.socket, older: true });
  await waitFor(() => expect(result.current.latest?.netQty).toBe(30));

  act(() => feed.emit(programFrame(liveRow("09:01:00", 5, 5))));
  await waitFor(() => expect(times(result.current.lines)).toEqual(["live:09:01:00"]));
  expect(result.current.loadOlder).toBeUndefined();
  await waitFor(() => expect(route.historyCalls()).toBe(2));
});

test("첫 쪽을 먼저 보이고 나머지는 커서로 한 번 저절로 이어 받는다", async () => {
  const older = deferred<ProgramTradeTimeline>();
  const route = routeJson((path) => (path.includes("cursor=") ? older.promise : timeline([point("09:03:00", 40), point("09:02:00", 30)], { truncated: true, nextCursor: "c1" })));
  const { result } = renderTape({ active: true, socket: fakeFeedSocket().socket, older: true });
  await waitFor(() => expect(result.current.olderBottom).toEqual({ kind: "loading", cursor: "c1" }));
  expect(result.current.status).toBe("ready");
  expect(times(result.current.lines)).toEqual(["history:09:03:00"]);

  act(() => result.current.loadOlder!("c1"));
  await act(async () => older.resolve(timeline([point("09:01:00", 20), point("09:00:00", 10)], { truncated: true, nextCursor: "c2" })));
  await waitFor(() => expect(result.current.olderBottom).toEqual({ kind: "more", cursor: "c2" }));
  expect(times(result.current.lines)).toEqual(["history:09:01:00", "history:09:02:00", "history:09:03:00"]);
  expect(result.current.trend).toEqual([10, 20, 30, 40]);
  expect(route.paths.filter((path) => path.includes("cursor="))).toHaveLength(1);
});

test("이전 줄은 커서를 따라 붙고, 같은 커서가 되돌아오면 끊김으로 끝난다", async () => {
  const route = routeJson((path) => {
    if (path.endsWith("cursor=c1")) return timeline([point("09:01:00", 20), point("09:00:00", 10)], { truncated: true, nextCursor: "c2" });
    if (path.endsWith("cursor=c2")) return timeline([point("08:59:00", 5)], { truncated: true, nextCursor: "c2" });
    return timeline([point("09:02:00", 30), point("09:01:00", 20)], { truncated: true, nextCursor: "c1" });
  });
  const { result } = renderTape({ active: true, socket: fakeFeedSocket().socket, older: true });
  await waitFor(() => expect(result.current.olderBottom).toEqual({ kind: "more", cursor: "c2" }));
  expect(times(result.current.lines)).toEqual(["history:09:01:00", "history:09:02:00"]);

  act(() => result.current.loadOlder!("c2"));
  await waitFor(() => expect(result.current.olderBottom).toEqual({ kind: "cut" }));
  expect(route.paths.filter((path) => path.includes("cursor="))).toHaveLength(2);
});

test("휴대폰처럼 이전 줄을 끄면 이어 받기를 주지 않는다", async () => {
  routeJson(() => timeline([point("09:02:00", 30)], { truncated: true, nextCursor: "c1" }));
  const { result } = renderTape({ active: true, socket: fakeFeedSocket().socket });
  await waitFor(() => expect(result.current.status).toBe("ready"));
  expect(result.current.olderBottom).toEqual({ kind: "more", cursor: "c1" });
  expect(result.current.loadOlder).toBeUndefined();
});

test("이전 줄 읽기는 429 뒤 다시 받고 세 번 연속 429면 실패로 둔다", async () => {
  const opening = Array.from({ length: 301 }, (_, i) => point(`09:${String(10 + Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}`, 30 + i));
  routeJson(() => timeline(opening, { truncated: true, nextCursor: "c1" }));
  const { result } = renderTape({ active: true, socket: fakeFeedSocket().socket, older: true });
  await waitFor(() => expect(result.current.olderBottom.kind).toBe("more"));

  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  let olderCalls = 0;
  vi.spyOn(http, "getJson").mockImplementation(async () => {
    olderCalls += 1;
    if (olderCalls === 1) throw new ApiRequestError("rate_limited", "한도 초과", { reason: "rate_limited", retryAt: Math.ceil(serverNow(useServerClock.getState().serverTimeOrigin) / 1000) + 1 });
    return timeline([point("09:01:00", 20)]) as never;
  });
  act(() => result.current.loadOlder!("c1"));
  expect(result.current.olderBottom.kind).toBe("loading");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(3_500);
  });
  expect(olderCalls).toBe(2);
  expect(result.current.olderBottom).toEqual({ kind: "end" });

  olderCalls = 0;
  vi.spyOn(http, "getJson").mockImplementation(async () => {
    olderCalls += 1;
    throw new ApiRequestError("rate_limited", "한도 초과", { reason: "rate_limited", retryAt: Math.ceil(serverNow(useServerClock.getState().serverTimeOrigin) / 1000) + 1 });
  });
  const bottomCursor = "c9";
  act(() => result.current.loadOlder!(bottomCursor));
  for (let i = 0; i < 3; i += 1) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_500);
    });
  }
  expect(olderCalls).toBe(3);
  expect(result.current.olderBottom).toEqual({ kind: "failed", cursor: bottomCursor });
});
