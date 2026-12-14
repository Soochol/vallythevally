import { expect, test } from "vitest";
import type { Bar } from "../api/generated/Bar";
import type { BarsPage } from "../api/generated/BarsPage";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { TradePrint } from "../api/generated/TradePrint";
import type { SeriesKey } from "../api/bars";
import { ApiRequestError } from "../api/http";
import type { FeedEvent, QuoteEvent, SubEvent } from "../feed/marketSocket";
import type { BarRoute, FeedRoute } from "../feed/hubRoutes";
import { barRouteWithFallback, feedRouteWithFallback, PUBLIC_DAY_BAR_POLL_MS, PUBLIC_MINUTE_BAR_POLL_MS, PUBLIC_RETRY_MS, PUBLIC_QUOTES_POLL_MS, PUBLIC_TRADES_POLL_MS, restBarRoute, restFeedRoute, restWatchRoute, type PollDeps } from "./restFeeds";
import type { ProgramTradePoint } from "../api/generated/ProgramTradePoint";

const SAMSUNG = "005930" as SymbolCode;
const MINUTE: SeriesKey = { symbol: SAMSUNG, venue: "combined", period: "1m" };
const NOW_MS = Date.parse("2026-11-09T10:00:00+09:00");
const DAY_START = Date.parse("2026-11-09T00:00:00+09:00") / 1000;

const bar = (t: number, c: number): Bar => ({ t, o: c, h: c, l: c, c, v: 1 });

const page = (bars: Bar[], current: Bar | null): BarsPage => ({ symbol: SAMSUNG, venue: "combined", period: "1m", bars, current, nextBefore: null, seq: null });

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function polled(replies: unknown[], hidden = () => false, random = () => 0.5) {
  const pending: { run: () => void; delayMs: number }[] = [];
  const asked: string[] = [];
  const deps: PollDeps = {
    set: (run, delayMs) => {
      const entry = { run, delayMs };
      pending.push(entry);
      return entry;
    },
    clear: (handle) => {
      const at = pending.indexOf(handle as (typeof pending)[number]);
      if (at >= 0) pending.splice(at, 1);
    },
    hidden,
    random,
    nowMs: () => NOW_MS,
    getJson: <T,>(path: string) => {
      asked.push(path);
      const reply = replies.shift();
      return reply instanceof Error || reply === undefined ? Promise.reject(reply ?? new Error("없음")) : Promise.resolve(reply as T);
    },
  };
  const next = async () => {
    pending.shift()!.run();
    await flush();
  };
  return { deps, pending, asked, next };
}

const shown = (events: SubEvent[]) => events.map((event) => [event.type, "bar" in event ? `${event.bar.t}:${event.bar.c}` : "current" in event ? event.current?.c ?? null : null]);

test("REST 봉 경로는 현재 봉으로 구독을 열고, 같은 구간은 bar로, 닫힌 구간은 모두 확정한 뒤 다음 봉을 보낸다", async () => {
  const { deps, pending, asked, next } = polled([page([bar(0, 1)], bar(60, 2)), page([bar(0, 1)], bar(60, 3)), page([bar(60, 4), bar(120, 5)], bar(180, 6))]);
  const events: SubEvent[] = [];
  const stop = restBarRoute(deps).subscribe(MINUTE, "s1", (event) => events.push(event));
  await flush();
  expect(pending.map((entry) => entry.delayMs)).toEqual([PUBLIC_MINUTE_BAR_POLL_MS]);
  await next();
  await next();
  expect(shown(events)).toEqual([["subscribed", 2], ["bar", "60:3"], ["confirmed", "60:4"], ["confirmed", "120:5"], ["bar", "180:6"]]);
  expect(asked.every((path) => path.startsWith("/api/bars?") && path.includes("limit=2"))).toBe(true);
  stop();
  expect(pending).toEqual([]);
});

test("장 마감으로 현재 봉이 사라져도 마지막 봉을 확정하고, 실패는 늦춰 다시 묻는다", async () => {
  const { deps, pending, next } = polled([page([], bar(60, 1)), new Error("끊김"), page([bar(60, 2)], null)]);
  const events: SubEvent[] = [];
  restBarRoute(deps).subscribe({ ...MINUTE, period: "D" }, "s1", (event) => events.push(event));
  await flush();
  expect(pending.map((entry) => entry.delayMs)).toEqual([PUBLIC_DAY_BAR_POLL_MS]);
  await next();
  expect(pending.map((entry) => entry.delayMs)).toEqual([PUBLIC_RETRY_MS]);
  await next();
  expect(shown(events)).toEqual([["subscribed", 1], ["confirmed", "60:2"]]);
});

test("확정할 앞 봉이 응답에 없으면 현재 봉이 있든 없든 reload로 다시 받게 한다", async () => {
  const { deps, next } = polled([page([], bar(60, 1)), page([bar(120, 2)], bar(180, 3)), page([bar(180, 4)], bar(240, 5)), page([bar(300, 6)], null)]);
  const events: SubEvent[] = [];
  restBarRoute(deps).subscribe(MINUTE, "s1", (event) => events.push(event));
  await flush();
  await next();
  await next();
  await next();
  expect(shown(events)).toEqual([["subscribed", 1], ["reload", null], ["bar", "180:3"], ["confirmed", "180:4"], ["bar", "240:5"], ["reload", null]]);
  expect(events.filter((event) => event.type === "reload").map((event) => event.type === "reload" && event.from)).toEqual([60, 240]);
});

test("없는 종목처럼 끝난 오류는 sub_error로 알리고 다시 묻지 않으며, 숨은 탭에서는 묻지 않는다", async () => {
  const missing = polled([new ApiRequestError("unknown_symbol", "없는 종목")]);
  const events: SubEvent[] = [];
  restBarRoute(missing.deps).subscribe(MINUTE, "s1", (event) => events.push(event));
  await flush();
  expect(events).toEqual([{ type: "sub_error", sub: "s1", code: "unknown_symbol" }]);
  expect(missing.pending).toEqual([]);

  let hidden = false;
  const quiet = polled([page([], bar(60, 1))], () => hidden);
  restBarRoute(quiet.deps).subscribe(MINUTE, "s2", () => {});
  await flush();
  hidden = true;
  await quiet.next();
  expect(quiet.asked).toHaveLength(1);
  expect(quiet.pending).toHaveLength(1);
});

const print = (time: string, quantity: number): TradePrint => ({ time, price: 70_000, quantity, exchange: null });

const tape = (trades: TradePrint[]) => ({ symbol: SAMSUNG, venue: "krx", trades, skippedRows: 0 });

test("체결 경로는 첫 조회로 기준만 잡고, 처음 보내는 묶음은 기준 초 뒤의 체결만, 이후에는 같은 초에 늘어난 체결까지 오래된 순서로 요청 거래소를 붙여 보낸다", async () => {
  const { deps, pending, asked, next } = polled([
    tape([print("09:00:03", 1), print("09:00:02", 2)]),
    tape([print("09:00:04", 6), print("09:00:03", 5), print("09:00:03", 1), print("09:00:02", 2)]),
    tape([print("09:00:04", 8), print("09:00:04", 6), print("09:00:03", 5)]),
    tape([print("09:00:05", 7), print("09:00:04", 8)]),
  ]);
  const events: FeedEvent[] = [];
  restFeedRoute(deps).subscribe({ symbol: SAMSUNG, kind: "trades", venue: "krx" }, "f1", (event) => events.push(event));
  await flush();
  expect(events).toEqual([{ type: "feed_subscribed", sub: "f1", kind: "trades" }]);
  expect(pending.map((entry) => entry.delayMs)).toEqual([PUBLIC_TRADES_POLL_MS]);
  await next();
  await next();
  await next();
  const batches = events.filter((event) => event.type === "feed_trades").map((event) => event.trades.map((trade) => [trade.t - DAY_START, trade.qty, trade.venue]));
  expect(batches).toEqual([[[32_404, 6, "krx"]], [[32_404, 8, "krx"]], [[32_405, 7, "krx"]]]);
  expect(asked[0]).toBe("/api/symbols/005930/trades?venue=krx&limit=500&pages=1");
});

test("첫 조회가 비어 있으면 이어서 온 당일 첫 체결부터 모두 보낸다", async () => {
  const { deps, next } = polled([tape([]), tape([print("09:00:01", 3), print("09:00:00", 2)])]);
  const events: FeedEvent[] = [];
  restFeedRoute(deps).subscribe({ symbol: SAMSUNG, kind: "trades" }, "f1", (event) => events.push(event));
  await flush();
  await flush();
  await next();
  expect(events.filter((event) => event.type === "feed_trades").map((event) => event.trades.map((trade) => [trade.t - DAY_START, trade.qty, trade.venue]))).toEqual([[[32_400, 2, null], [32_401, 3, null]]]);
});

test("호가는 매번 보내고 시간외 잔량이 있으면 함께 보내며, 일시 오류는 feed_link로 끊김과 회복을 알린다", async () => {
  const book = (bid: number) => ({ symbol: SAMSUNG, asks: [], bids: [{ price: bid, quantity: 3 }], totalAskQuantity: 0, totalBidQuantity: 3, afterHoursAskQuantity: bid === 70_100 ? 40 : null, afterHoursBidQuantity: bid === 70_100 ? 50 : null, bookTime: "09:30:00", expected: null });
  const { deps, next } = polled([book(70_000), new Error("503"), book(70_100)]);
  const events: FeedEvent[] = [];
  restFeedRoute(deps).subscribe({ symbol: SAMSUNG, kind: "book", venue: "combined" }, "f1", (event) => events.push(event));
  await flush();
  await flush();
  await next();
  await next();
  expect(events.map((event) => (event.type === "feed_book" ? `book ${event.book.bids[0]?.price} ${event.book.t - DAY_START}` : event.type === "feed_link" ? `link ${event.live}` : event.type === "feed_after_hours" ? `after ${event.totals.askQty}/${event.totals.bidQty}` : event.type))).toEqual(["feed_subscribed", "book 70000 34200", "link false", "link true", "book 70100 34200", "after 40/50"]);
});

const point = (time: string, netQuantity: number): ProgramTradePoint => ({ time, price: 70_000, buyQuantity: 10, sellQuantity: 4, netQuantity, buyAmount: 3_000_000, sellAmount: 1_000_000, netAmount: netQuantity * 1_000_000 });

test("프로그램매매는 전일 폴백을 받은 뒤 오늘 첫 시점부터 실시간 행으로 보낸다", async () => {
  const { deps, asked, next } = polled([
    { symbol: SAMSUNG, points: [point("15:30:00", 99)], skippedRows: 0, date: "20261106" },
    { symbol: SAMSUNG, points: [point("09:00:01", 5), point("09:00:00", 3)], skippedRows: 0 },
    { symbol: SAMSUNG, points: [point("09:00:02", 9), point("09:00:01", 5)], skippedRows: 0 },
  ]);
  const events: FeedEvent[] = [];
  restFeedRoute(deps).subscribe({ symbol: SAMSUNG, kind: "program" }, "f1", (event) => events.push(event));
  await flush();
  await flush();
  await next();
  await next();
  expect(events.filter((event) => event.type === "feed_program").map((event) => [event.row.t - DAY_START, event.row.netQty, event.row.netQtyChange, event.row.netAmountChange])).toEqual([[32_400, 3, 3, 3], [32_401, 5, 2, 2], [32_402, 9, 4, 4]]);
  expect(asked[0]).toBe("/api/symbols/005930/program-trades");
});

test("거래원은 오늘 날짜와 커서로 이어 읽어 새 스냅샷을 모두 시간 순서로 보내고 다시 처음부터 오면 resync한다", async () => {
  const snapshot = (t: number) => ({ t: DAY_START + t, sells: [], buys: [] });
  const day = (cursor: string, reset: boolean, ts: number[]) => ({ symbol: SAMSUNG, date: "20261109", source: "flow", snapshots: ts.map(snapshot), gaps: [], live: true, cursor, reset });
  const { deps, asked, next } = polled([day("c1", true, [32_402, 32_401]), day("c2", false, [32_403, 32_404]), day("c3", true, [32_401])]);
  const events: FeedEvent[] = [];
  restFeedRoute(deps).subscribe({ symbol: SAMSUNG, kind: "brokers" }, "f1", (event) => events.push(event));
  await flush();
  await flush();
  await next();
  await next();
  expect(events.map((event) => (event.type === "feed_brokers" ? event.brokers.t - DAY_START : event.type))).toEqual(["feed_subscribed", 32_401, 32_402, 32_403, 32_404, "resync", 32_401]);
  expect(asked).toEqual(["/api/symbols/005930/brokers?date=20261109", "/api/symbols/005930/brokers?date=20261109&after=c1", "/api/symbols/005930/brokers?date=20261109&after=c2"]);
});

test("허브가 맡는 구독은 허브로, 나머지는 대신 경로로 보내고 실시간이 없는 종류는 구독 완료만 알린다", async () => {
  const used: string[] = [];
  const hubBars: BarRoute = { handles: (key) => key.period === "1m", subscribe: (key) => (used.push(`hub ${key.period}`), () => {}) };
  const restBars: BarRoute = { handles: () => true, subscribe: (key) => (used.push(`rest ${key.period}`), () => {}) };
  const bars = barRouteWithFallback(hubBars, restBars);
  bars.subscribe(MINUTE, "s1", () => {});
  bars.subscribe({ ...MINUTE, period: "D" }, "s2", () => {});
  barRouteWithFallback(null, restBars).subscribe(MINUTE, "s3", () => {});
  expect(used).toEqual(["hub 1m", "rest D", "rest 1m"]);

  const hubFeeds: FeedRoute = { handles: (request) => request.kind === "book", subscribe: () => (used.push("hub book"), () => {}) };
  const { deps, asked } = polled([]);
  const feeds = feedRouteWithFallback(hubFeeds, restFeedRoute(deps));
  const events: FeedEvent[] = [];
  feeds.subscribe({ symbol: SAMSUNG, kind: "book" }, "f1", () => {});
  feeds.subscribe({ symbol: SAMSUNG, kind: "micro" }, "f2", (event) => events.push(event));
  const stopped = feeds.subscribe({ symbol: SAMSUNG, kind: "brokers" }, "f3", (event) => events.push(event));
  stopped();
  await flush();
  expect(used.at(-1)).toBe("hub book");
  expect(events).toEqual([{ type: "feed_subscribed", sub: "f2", kind: "micro" }]);
  expect(asked).toEqual([]);
});

test("관심종목 현재가는 보이는 목록을 200종목씩 나눠 되풀이해 읽고, 목록이 바뀌면 옛 조회를 멈춘다", async () => {
  const quote = (symbol: string) => ({ symbol, price: 1, change: 0, changeRate: 0, volume: 0, t: 0, source: "realtime", venue: "combined" });
  const { deps, pending, asked, next } = polled([[quote("005930")], [quote("005930")]]);
  const route = restWatchRoute(deps);
  const events: QuoteEvent[] = [];
  route.watch([SAMSUNG], "combined", (event) => events.push(event));
  route.watch([SAMSUNG], "combined", (event) => events.push(event));
  await flush();
  expect(pending.map((entry) => entry.delayMs)).toEqual([PUBLIC_QUOTES_POLL_MS]);
  await next();
  expect(events).toEqual([{ type: "quotes", venue: "combined", quotes: [quote("005930")] }, { type: "quotes", venue: "combined", quotes: [quote("005930")] }]);
  expect(asked).toEqual(["/api/quotes?symbols=005930&venue=combined", "/api/quotes?symbols=005930&venue=combined"]);
  route.watch([], "combined", () => {});
  expect(pending).toEqual([]);
  const many = polled([]);
  restWatchRoute(many.deps).watch(Array.from({ length: 201 }, (_, i) => String(100_000 + i) as SymbolCode), "krx", () => {});
  await flush();
  expect(many.asked.map((path) => path.split("symbols=")[1]!.split("&")[0]!.split(",").length)).toEqual([200, 1]);
});

const failure = (retryAt: number | null = null) => new ApiRequestError("kiwoom_unavailable", "m", { reason: "upstream_maintenance" as never, retryAt });

test("연속 실패는 15초→30초→1분→2분으로 늦추고 2분에서 멈추며, 성공하면 처음으로 돌아간다", async () => {
  const { deps, pending, next } = polled([failure(), failure(), failure(), failure(), failure(), page([bar(0, 1)], bar(60, 2)), failure()]);
  const stop = restBarRoute(deps).subscribe(MINUTE, "s1", () => {});
  await flush();
  const delays: number[] = [];
  for (let n = 0; n < 5; n += 1) {
    delays.push(pending[0]!.delayMs);
    if (n < 4) await next();
  }
  expect(delays).toEqual([15_000, 30_000, 60_000, 120_000, 120_000]);
  await next();
  expect(pending[0]!.delayMs).toBe(PUBLIC_MINUTE_BAR_POLL_MS);
  await next();
  expect(pending[0]!.delayMs).toBe(15_000);
  stop();
});

test("실패 간격은 ±20% 안에서 흩어진다", async () => {
  const low = polled([failure()], () => false, () => 0);
  restBarRoute(low.deps).subscribe(MINUTE, "s1", () => {});
  await flush();
  const high = polled([failure()], () => false, () => 1);
  restBarRoute(high.deps).subscribe(MINUTE, "s1", () => {});
  await flush();
  expect([low.pending[0]!.delayMs, high.pending[0]!.delayMs]).toEqual([12_000, 18_000]);
});

test("서버가 다시 시도할 시각을 주면 그 시각까지 기다리고, 지난 시각이면 백오프를 쓴다", async () => {
  const future = polled([failure(NOW_MS / 1000 + 45)]);
  restBarRoute(future.deps).subscribe(MINUTE, "s1", () => {});
  await flush();
  expect(future.pending[0]!.delayMs).toBeGreaterThanOrEqual(45_000);
  expect(future.pending[0]!.delayMs).toBeLessThanOrEqual(54_000);
  const past = polled([failure(NOW_MS / 1000 - 5)]);
  restBarRoute(past.deps).subscribe(MINUTE, "s1", () => {});
  await flush();
  expect(past.pending[0]!.delayMs).toBe(15_000);
});

test("같은 경로를 구독하는 여러 곳은 요청 하나를 나눠 쓰고, 마지막 구독이 끝나야 멈춘다", async () => {
  const { deps, pending, asked, next } = polled([page([bar(0, 1)], bar(60, 2)), page([bar(0, 1)], bar(60, 3))]);
  const first: SubEvent[] = [];
  const second: SubEvent[] = [];
  const route = restBarRoute(deps);
  const stopFirst = route.subscribe(MINUTE, "a", (event) => first.push(event));
  const stopSecond = route.subscribe(MINUTE, "b", (event) => second.push(event));
  await flush();
  expect(asked).toHaveLength(1);
  expect(shown(first)).toEqual([["subscribed", 2]]);
  expect(shown(second)).toEqual([["subscribed", 2]]);
  await next();
  expect(asked).toHaveLength(2);
  expect(shown(first).at(-1)).toEqual(["bar", "60:3"]);
  expect(shown(second).at(-1)).toEqual(["bar", "60:3"]);
  stopFirst();
  expect(pending).toHaveLength(1);
  stopSecond();
  expect(pending).toHaveLength(0);
});

test("나중에 구독한 곳은 마지막으로 받은 응답을 바로 받고, 다른 경로는 따로 묻는다", async () => {
  const { deps, asked } = polled([page([bar(0, 1)], bar(60, 2)), page([bar(0, 1)], bar(60, 9))]);
  const route = restBarRoute(deps);
  route.subscribe(MINUTE, "a", () => {});
  await flush();
  const late: SubEvent[] = [];
  route.subscribe(MINUTE, "b", (event) => late.push(event));
  await flush();
  expect(shown(late)).toEqual([["subscribed", 2]]);
  expect(asked).toHaveLength(1);
  route.subscribe({ ...MINUTE, period: "5m" }, "c", () => {});
  await flush();
  expect(asked).toHaveLength(2);
});

test("공유 중에 실패하면 모든 구독에 끊김을 알리고, 늦게 합류한 곳에도 끊긴 상태를 알린다", async () => {
  const { deps } = polled([failure(), page([], null)]);
  const first: FeedEvent[] = [];
  const route = restFeedRoute(deps);
  route.subscribe({ kind: "book", symbol: SAMSUNG, venue: "combined" }, "a", (event) => first.push(event));
  await flush();
  await flush();
  expect(first.map((event) => event.type)).toContain("feed_link");
  const late: FeedEvent[] = [];
  route.subscribe({ kind: "book", symbol: SAMSUNG, venue: "combined" }, "b", (event) => late.push(event));
  await flush();
  await flush();
  expect(late.filter((event) => event.type === "feed_link")).toEqual([{ type: "feed_link", sub: "b", live: false, at: NOW_MS / 1000 }]);
});

test("끊긴 동안 늦게 합류한 곳은 지난 응답을 먼저 받고 마지막에 끊김을 듣는다", async () => {
  const held = { symbol: SAMSUNG, asks: [], bids: [{ price: 70_000, quantity: 3 }], totalAskQuantity: 0, totalBidQuantity: 3, afterHoursAskQuantity: null, afterHoursBidQuantity: null, bookTime: "09:30:00", expected: null };
  const { deps, next } = polled([held, failure()]);
  const route = restFeedRoute(deps);
  route.subscribe({ kind: "book", symbol: SAMSUNG, venue: "combined" }, "a", () => {});
  await flush();
  await next();
  const late: FeedEvent[] = [];
  route.subscribe({ kind: "book", symbol: SAMSUNG, venue: "combined" }, "b", (event) => late.push(event));
  await flush();
  await flush();
  expect(late.map((event) => event.type)).toEqual(["feed_subscribed", "feed_book", "feed_link"]);
});

test("실패 중에 구독을 풀었다 다시 붙여도 쉬는 시간을 지키고, 성공하면 기억을 지운다", async () => {
  const { deps, pending, asked, next } = polled([failure(), failure(), page([bar(0, 1)], bar(60, 2)), page([bar(0, 1)], bar(60, 2))]);
  const route = restBarRoute(deps);
  const events: SubEvent[] = [];
  const stopFirst = route.subscribe(MINUTE, "a", () => {});
  await flush();
  expect(asked).toHaveLength(1);
  stopFirst();
  expect(pending).toHaveLength(0);
  route.subscribe(MINUTE, "b", (event) => events.push(event));
  await flush();
  expect(asked).toHaveLength(1);
  expect(pending.map((entry) => entry.delayMs)).toEqual([15_000]);
  await next();
  expect(asked).toHaveLength(2);
  expect(pending.map((entry) => entry.delayMs)).toEqual([30_000]);
  await next();
  expect(shown(events)).toEqual([["subscribed", 2]]);
  const stop = route.subscribe(MINUTE, "c", () => {});
  stop();
  const again = route.subscribe(MINUTE, "d", () => {});
  await flush();
  expect(asked).toHaveLength(3);
  again();
});

test("현재가 조회가 서버가 준 시각까지 쉬는 동안 목록이 바뀌어도 새 목록은 그 시각까지 요청하지 않는다", async () => {
  const quote = (symbol: string) => ({ symbol, price: 1, change: 0, changeRate: 0, volume: 0, t: 0, source: "realtime", venue: "combined" });
  const { deps, pending, asked, next } = polled([failure(NOW_MS / 1000 + 120), [quote("005930"), quote("000660")]]);
  const route = restWatchRoute(deps);
  route.watch([SAMSUNG], "combined", () => {});
  await flush();
  expect(asked).toEqual(["/api/quotes?symbols=005930&venue=combined"]);
  route.watch([SAMSUNG, "000660" as SymbolCode], "combined", () => {});
  await flush();
  expect(asked).toHaveLength(1);
  expect(pending.map((entry) => entry.delayMs)).toEqual([132_000]);
  await next();
  expect(asked).toEqual(["/api/quotes?symbols=005930&venue=combined", "/api/quotes?symbols=005930,000660&venue=combined"]);
});

test("서버가 준 시각 없이 실패한 뒤 목록이 바뀌면 새 목록은 바로 요청한다", async () => {
  const { deps, asked } = polled([failure()]);
  const route = restWatchRoute(deps);
  route.watch([SAMSUNG], "combined", () => {});
  await flush();
  route.watch([SAMSUNG, "000660" as SymbolCode], "combined", () => {});
  await flush();
  expect(asked).toHaveLength(2);
});
