import { expect, test } from "vitest";
import type { Bar } from "../api/generated/Bar";
import type { BarsPage } from "../api/generated/BarsPage";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { TradePrint } from "../api/generated/TradePrint";
import type { SeriesKey } from "../api/bars";
import { ApiRequestError } from "../api/http";
import type { FeedEvent, SubEvent } from "../api/socket";
import type { BarRoute, FeedRoute } from "../feed/legacy";
import { barRouteWithFallback, feedRouteWithFallback, PUBLIC_DAY_BAR_POLL_MS, PUBLIC_MINUTE_BAR_POLL_MS, PUBLIC_RETRY_MS, PUBLIC_TRADES_POLL_MS, restBarRoute, restFeedRoute, type PollDeps } from "./restFeeds";

const SAMSUNG = "005930" as SymbolCode;
const MINUTE: SeriesKey = { symbol: SAMSUNG, venue: "combined", period: "1m" };
const NOW_MS = Date.parse("2026-11-09T10:00:00+09:00");
const DAY_START = Date.parse("2026-11-09T00:00:00+09:00") / 1000;

const bar = (t: number, c: number): Bar => ({ t, o: c, h: c, l: c, c, v: 1 });

const page = (bars: Bar[], current: Bar | null): BarsPage => ({ symbol: SAMSUNG, venue: "combined", period: "1m", bars, current, nextBefore: null, seq: null });

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function polled(replies: unknown[], hidden = () => false) {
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

test("장 마감으로 현재 봉이 사라져도 마지막 봉을 확정하고, 앞 봉이 없으면 reload하며, 실패는 늦춰 다시 묻는다", async () => {
  const { deps, pending, next } = polled([page([], bar(60, 1)), page([bar(60, 2)], null), new Error("끊김"), page([bar(60, 2)], bar(300, 3))], () => false);
  const events: SubEvent[] = [];
  restBarRoute(deps).subscribe({ ...MINUTE, period: "D" }, "s1", (event) => events.push(event));
  await flush();
  expect(pending.map((entry) => entry.delayMs)).toEqual([PUBLIC_DAY_BAR_POLL_MS]);
  await next();
  await next();
  expect(pending.map((entry) => entry.delayMs)).toEqual([PUBLIC_RETRY_MS]);
  await next();
  expect(shown(events)).toEqual([["subscribed", 1], ["confirmed", "60:2"], ["bar", "300:3"]]);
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

test("체결 경로는 첫 조회로 기준만 잡고, 처음 보내는 묶음은 기준 초 전체를, 이후에는 새 체결만 오래된 순서로 요청 거래소를 붙여 보낸다", async () => {
  const { deps, pending, asked, next } = polled([
    tape([print("09:00:03", 1), print("09:00:02", 2)]),
    tape([print("09:00:04", 6), print("09:00:03", 5), print("09:00:03", 1), print("09:00:02", 2)]),
    tape([print("09:00:05", 7), print("09:00:04", 6), print("09:00:03", 5)]),
    tape([print("09:00:05", 7), print("09:00:04", 6)]),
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
  expect(batches).toEqual([
    [[32_403, 1, "krx"], [32_403, 5, "krx"], [32_404, 6, "krx"]],
    [[32_405, 7, "krx"]],
  ]);
  expect(asked[0]).toBe("/api/symbols/005930/trades?venue=krx&pages=1");
});

test("호가는 매번 보내고, 일시 오류는 feed_link로 끊김과 회복을 알린다", async () => {
  const book = (bid: number) => ({ symbol: SAMSUNG, asks: [], bids: [{ price: bid, quantity: 3 }], totalAskQuantity: 0, totalBidQuantity: 3, afterHoursAskQuantity: null, afterHoursBidQuantity: null, bookTime: "09:30:00", expected: null });
  const { deps, next } = polled([book(70_000), new Error("503"), book(70_100)]);
  const events: FeedEvent[] = [];
  restFeedRoute(deps).subscribe({ symbol: SAMSUNG, kind: "book", venue: "combined" }, "f1", (event) => events.push(event));
  await flush();
  await flush();
  await next();
  await next();
  expect(events.map((event) => (event.type === "feed_book" ? `book ${event.book.bids[0]?.price} ${event.book.t - DAY_START}` : event.type === "feed_link" ? `link ${event.live}` : event.type))).toEqual(["feed_subscribed", "book 70000 34200", "link false", "link true", "book 70100 34200"]);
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
