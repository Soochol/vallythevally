import { expect, test } from "vitest";
import type { Bar } from "../api/generated/Bar";
import type { BarsPage } from "../api/generated/BarsPage";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { BarsQuery, SeriesKey } from "../api/bars";
import type { FeedEvent, SubEvent } from "../api/socket";
import type { BarRoute, FeedRoute } from "../feed/legacy";
import { barRouteWithFallback, feedRouteWithFallback, PUBLIC_BAR_RETRY_MS, PUBLIC_DAY_BAR_POLL_MS, PUBLIC_MINUTE_BAR_POLL_MS, restBarRoute, settledFeedRoute, type Timers } from "./restFeeds";

const SAMSUNG = "005930" as SymbolCode;
const MINUTE: SeriesKey = { symbol: SAMSUNG, venue: "combined", period: "1m" };

const bar = (t: number, c: number): Bar => ({ t, o: c, h: c, l: c, c, v: 1 });

const page = (bars: Bar[], current: Bar | null): BarsPage => ({ symbol: SAMSUNG, venue: "combined", period: "1m", bars, current, nextBefore: null, seq: null });

function manualTimers() {
  const pending: { run: () => void; delayMs: number }[] = [];
  const timers: Timers = {
    set: (run, delayMs) => {
      const entry = { run, delayMs };
      pending.push(entry);
      return entry;
    },
    clear: (handle) => {
      const at = pending.indexOf(handle as (typeof pending)[number]);
      if (at >= 0) pending.splice(at, 1);
    },
    hidden: () => false,
  };
  return { timers, pending };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function polled(replies: (BarsPage | Error)[]) {
  const asked: BarsQuery[] = [];
  const fetchPage = (query: BarsQuery) => {
    asked.push(query);
    const reply = replies.shift();
    return reply instanceof Error || reply === undefined ? Promise.reject(reply ?? new Error("없음")) : Promise.resolve(reply);
  };
  return { asked, fetchPage };
}

test("REST 봉 경로는 현재 봉으로 구독을 열고, 같은 구간은 bar로, 다음 구간은 앞 봉을 확정한 뒤 bar로 보낸다", async () => {
  const { timers, pending } = manualTimers();
  const { asked, fetchPage } = polled([page([bar(0, 1)], bar(60, 2)), page([bar(0, 1)], bar(60, 2)), page([bar(0, 1)], bar(60, 3)), page([bar(60, 4)], bar(120, 5))]);
  const events: SubEvent[] = [];
  const stop = restBarRoute(fetchPage, timers).subscribe(MINUTE, "s1", (event) => events.push(event));
  for (let poll = 0; poll < 4; poll++) {
    await flush();
    expect(pending.map((entry) => entry.delayMs)).toEqual([PUBLIC_MINUTE_BAR_POLL_MS]);
    if (poll < 3) pending.shift()!.run();
  }
  expect(events.map((event) => [event.type, "bar" in event ? `${event.bar.t}:${event.bar.c}` : "current" in event ? event.current?.c : null])).toEqual([
    ["subscribed", 2],
    ["bar", "60:3"],
    ["confirmed", "60:4"],
    ["bar", "120:5"],
  ]);
  expect(asked.every((query) => query.limit === 2 && query.symbol === SAMSUNG && query.period === "1m")).toBe(true);
  stop();
  expect(pending).toEqual([]);
});

test("확정할 앞 봉이 없으면 reload로 차트를 다시 받게 하고, 두 구간이 닫혔으면 둘 다 확정하며, 실패하면 늦춰 다시 묻는다", async () => {
  const { timers, pending } = manualTimers();
  const { fetchPage } = polled([new Error("끊김"), page([], bar(60, 1)), page([bar(120, 2)], bar(180, 3)), page([bar(180, 4), bar(240, 5)], bar(300, 6))]);
  const events: SubEvent[] = [];
  restBarRoute(fetchPage, timers).subscribe({ ...MINUTE, period: "D" }, "s1", (event) => events.push(event));
  await flush();
  expect(pending.map((entry) => entry.delayMs)).toEqual([PUBLIC_BAR_RETRY_MS]);
  pending.shift()!.run();
  await flush();
  expect(pending.map((entry) => entry.delayMs)).toEqual([PUBLIC_DAY_BAR_POLL_MS]);
  pending.shift()!.run();
  await flush();
  pending.shift()!.run();
  await flush();
  expect(events.map((event) => event.type)).toEqual(["subscribed", "reload", "bar", "confirmed", "confirmed", "bar"]);
  expect(events.slice(3).map((event) => ("bar" in event ? event.bar.t : null))).toEqual([180, 240, 300]);
  expect(events[1]).toMatchObject({ type: "reload", reason: "gap_filled", from: 60 });
});

test("허브가 맡는 구독은 허브로, 나머지는 대신 경로로 보낸다", async () => {
  const used: string[] = [];
  const hubBars: BarRoute = { handles: (key) => key.period === "1m", subscribe: (key) => (used.push(`hub ${key.period}`), () => {}) };
  const restBars: BarRoute = { handles: () => true, subscribe: (key) => (used.push(`rest ${key.period}`), () => {}) };
  const bars = barRouteWithFallback(hubBars, restBars);
  bars.subscribe(MINUTE, "s1", () => {});
  bars.subscribe({ ...MINUTE, period: "D" }, "s2", () => {});
  barRouteWithFallback(null, restBars).subscribe(MINUTE, "s3", () => {});
  expect(used).toEqual(["hub 1m", "rest D", "rest 1m"]);

  const hubFeeds: FeedRoute = { handles: (request) => request.kind === "book", subscribe: () => (used.push("hub book"), () => {}) };
  const feeds = feedRouteWithFallback(hubFeeds, settledFeedRoute());
  const events: FeedEvent[] = [];
  feeds.subscribe({ symbol: SAMSUNG, kind: "book" }, "f1", () => {});
  feeds.subscribe({ symbol: SAMSUNG, kind: "program" }, "f2", (event) => events.push(event));
  const stopped = feeds.subscribe({ symbol: SAMSUNG, kind: "brokers" }, "f3", (event) => events.push(event));
  stopped();
  await flush();
  expect(used.at(-1)).toBe("hub book");
  expect(events).toEqual([{ type: "feed_subscribed", sub: "f2", kind: "program" }]);
});
