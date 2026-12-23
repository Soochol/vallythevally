import { describe, expect, test } from "vitest";
import type { BarsPage } from "../../api/generated/BarsPage";
import type { BookState } from "../../api/generated/contract/BookState";
import type { IndexState } from "../../api/generated/contract/IndexState";
import type { QuoteState } from "../../api/generated/contract/QuoteState";
import type { TradePrint } from "../../api/generated/contract/TradePrint";
import type { FeedEvent, SubEvent } from "../marketSocket";
import { barRouteWithFallback } from "../../session/restFeeds";
import type { HubFeed } from "../client";
import { hubBarRoute, hubFeedRoute } from "../hubRoutes";
import type { HubEvent, StreamRef } from "../protocol";
import { EngineFeed, engineCarries } from "./engineFeed";
import { pastSeed, type PastBars } from "./pastBars";

const MIN = 1_700_000_040_000;
const TRADES: StreamRef = { channel: "trades", venue: "combined", symbol: "005930" };
const print = (atMs: number, price: number, side: "buy" | "sell" = "buy"): TradePrint => ({ atMs, price, quantity: 3, side, venue: "krx" });
const book = (atMs: number): BookState => ({ atMs, asks: [{ price: 70_100, quantity: 5 }], bids: [{ price: 70_000, quantity: 4 }], totalAskQuantity: 5, totalBidQuantity: 4, expected: null });
const quote = (atMs: number, price: number): QuoteState => ({ atMs, price, previousClose: 70_000, open: 70_100, high: price, low: 69_900, volume: 12_345, tradedWon: 876_543_000 });
const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};
const page = (current: BarsPage["current"]): BarsPage => ({ symbol: "005930", venue: "combined", period: "1m", bars: [], current, nextBefore: null, seq: null });

function rig() {
  let now = MIN;
  const feed = new EngineFeed({ now: () => now });
  return { feed, setNow: (value: number) => (now = value) };
}

const collect = (feed: EngineFeed, ref: StreamRef) => {
  const events: HubEvent[] = [];
  const stop = feed.subscribe(ref, (event) => events.push(event));
  return { events, stop };
};

describe("엔진 피드", () => {
  test("자리가 없는 종목은 사건이 없고, 자리가 생기면 subscribed와 빈 snapshot을 보낸다", async () => {
    const { feed } = rig();
    const got = collect(feed, TRADES);
    await flush();
    feed.receiveMarket([{ type: "trades", symbol: "005930", venue: "combined", prints: [print(MIN, 70_000)] }]);
    expect(got.events).toEqual([]);
    feed.setSeats(new Set(["005930"]), true);
    expect(got.events.map((event) => event.type)).toEqual(["subscribed", "frame"]);
    expect(got.events[1]).toMatchObject({ frame: { kind: "snapshot", sequence: 1, body: { channel: "trades", data: [] } } });
  });

  test("체결은 delta로 순서 번호를 1씩 늘려 내고, 구독하지 않은 종목은 버린다", async () => {
    const { feed } = rig();
    const got = collect(feed, TRADES);
    feed.setSeats(new Set(["005930", "000660"]), true);
    feed.receiveMarket([{ type: "trades", symbol: "000660", venue: "combined", prints: [print(MIN, 1)] }, { type: "trades", symbol: "005930", venue: "combined", prints: [print(MIN, 70_000)] }]);
    feed.receiveMarket([{ type: "trades", symbol: "005930", venue: "combined", prints: [print(MIN + 1, 70_100)] }]);
    const frames = got.events.filter((event) => event.type === "frame");
    expect(frames.map((event) => (event as { frame: { kind: string; sequence: number } }).frame).map((frame) => [frame.kind, frame.sequence])).toEqual([["snapshot", 1], ["delta", 2], ["delta", 3]]);
  });

  test("호가와 거래원은 처음 상태를 snapshot으로, 이후를 delta로 낸다", () => {
    const { feed } = rig();
    const got = collect(feed, { channel: "book", venue: "combined", symbol: "005930" });
    feed.setSeats(new Set(["005930"]), true);
    feed.receiveMarket([{ type: "book", symbol: "005930", venue: "combined", state: book(1) }]);
    feed.receiveMarket([{ type: "book", symbol: "005930", venue: "combined", state: book(2) }]);
    expect(got.events.slice(1).map((event) => (event as { frame: { kind: string } }).frame.kind)).toEqual(["snapshot", "delta"]);
  });

  test("호가는 거래소별(combined·krx·nxt)로 따로 배달한다", () => {
    const { feed } = rig();
    const venues = ["combined", "krx", "nxt"] as const;
    const got = venues.map((venue) => collect(feed, { channel: "book", venue, symbol: "005930" }));
    feed.setSeats(new Set(["005930"]), true);
    feed.receiveMarket(venues.map((venue, index) => ({ type: "book", symbol: "005930", venue, state: book(index + 1) })));
    expect(got.map(({ events }) => events.flatMap((event) => (event.type === "frame" && event.frame.body.channel === "book" ? [[event.frame.venue, event.frame.body.data.atMs]] : [])))).toEqual([
      [["combined", 1]],
      [["krx", 2]],
      [["nxt", 3]],
    ]);
  });

  test("직결 호가의 extractedRange는 EngineFeed와 hubFeedRoute를 거쳐 그대로 전달된다", async () => {
    const { feed } = rig();
    const events: FeedEvent[] = [];
    hubFeedRoute(feed).subscribe({ symbol: "005930", kind: "book", venue: "krx" }, "b1", (event) => events.push(event));
    feed.setSeats(new Set(["005930"]), true);
    feed.receiveMarket([
      {
        type: "book",
        symbol: "005930",
        venue: "krx",
        state: { ...book(1_000), extractedRange: { maxAsk: 71_000, minBid: 69_000 } },
      },
    ]);
    expect(events).toContainEqual({
      type: "feed_book",
      sub: "b1",
      book: {
        t: 1,
        asks: [{ price: 70_100, qty: 5 }],
        bids: [{ price: 70_000, qty: 4 }],
        totalAskQty: 5,
        totalBidQty: 4,
        expected: null,
        extractedRange: { maxAsk: 71_000, minBid: 69_000 },
      },
    });
    const late: FeedEvent[] = [];
    hubFeedRoute(feed).subscribe({ symbol: "005930", kind: "book", venue: "krx" }, "b2", (event) => late.push(event));
    await flush();
    expect(late).toContainEqual({
      type: "feed_book",
      sub: "b2",
      book: {
        t: 1,
        asks: [{ price: 70_100, qty: 5 }],
        bids: [{ price: 70_000, qty: 4 }],
        totalAskQty: 5,
        totalBidQty: 4,
        expected: null,
        extractedRange: { maxAsk: 71_000, minBid: 69_000 },
      },
    });
  });

  test("quote 채널은 처음 상태를 snapshot, 이후를 delta로 내고 두 번째 구독자에게 최신 캐시를 보낸다", async () => {
    const { feed } = rig();
    const ref: StreamRef = { channel: "quote", venue: "combined", symbol: "005930" };
    expect(engineCarries(ref)).toBe(true);
    const first = collect(feed, ref);
    feed.setSeats(new Set(["005930"]), true);
    const q1 = quote(MIN, 70_500);
    const q2 = quote(MIN + 1_000, 71_200);
    feed.receiveMarket([{ type: "quote", symbol: "005930", venue: "combined", state: q1 }]);
    feed.receiveMarket([{ type: "quote", symbol: "005930", venue: "combined", state: q2 }]);
    expect(first.events).toEqual([
      { type: "subscribed", stream: ref },
      { type: "frame", stream: ref, frame: { kind: "snapshot", venue: "combined", symbol: 0, sequence: 1, body: { channel: "quote", data: q1 } } },
      { type: "frame", stream: ref, frame: { kind: "delta", venue: "combined", symbol: 0, sequence: 2, body: { channel: "quote", data: q2 } } },
    ]);
    const second = collect(feed, ref);
    await flush();
    expect(second.events).toEqual([
      { type: "subscribed", stream: ref },
      { type: "frame", stream: ref, frame: { kind: "cache", venue: "combined", symbol: 0, sequence: 2, body: { channel: "quote", data: q2 } } },
    ]);
  });

  test("quote 채널은 거래소별(combined·krx·nxt)로 독립 라우팅되고 frame.venue와 캐시를 유지한다", async () => {
    const { feed } = rig();
    const krxRef: StreamRef = { channel: "quote", venue: "krx", symbol: "005930" };
    const nxtRef: StreamRef = { channel: "quote", venue: "nxt", symbol: "005930" };
    expect(engineCarries(krxRef)).toBe(true);
    expect(engineCarries(nxtRef)).toBe(true);
    const krxSub = collect(feed, krxRef);
    const nxtSub = collect(feed, nxtRef);
    feed.setSeats(new Set(["005930"]), true);
    const krxQuote = quote(MIN, 70_400);
    const nxtQuote = quote(MIN + 500, 70_600);
    feed.receiveMarket([
      { type: "quote", symbol: "005930", venue: "krx", state: krxQuote },
      { type: "quote", symbol: "005930", venue: "nxt", state: nxtQuote },
    ]);
    expect(krxSub.events).toEqual([
      { type: "subscribed", stream: krxRef },
      { type: "frame", stream: krxRef, frame: { kind: "snapshot", venue: "krx", symbol: 0, sequence: 1, body: { channel: "quote", data: krxQuote } } },
    ]);
    expect(nxtSub.events).toEqual([
      { type: "subscribed", stream: nxtRef },
      { type: "frame", stream: nxtRef, frame: { kind: "snapshot", venue: "nxt", symbol: 0, sequence: 1, body: { channel: "quote", data: nxtQuote } } },
    ]);
    const krxSecond = collect(feed, krxRef);
    await flush();
    expect(krxSecond.events).toEqual([
      { type: "subscribed", stream: krxRef },
      { type: "frame", stream: krxRef, frame: { kind: "cache", venue: "krx", symbol: 0, sequence: 1, body: { channel: "quote", data: krxQuote } } },
    ]);
  });

  test("expected 채널은 통합 호가의 예상체결가가 0보다 클 때만 그 호가 시각으로 낸다", async () => {
    const { feed } = rig();
    const ref: StreamRef = { channel: "expected", venue: "combined", symbol: "005930" };
    expect(engineCarries(ref)).toBe(true);
    const got = collect(feed, ref);
    const books = collect(feed, { channel: "book", venue: "combined", symbol: "005930" });
    feed.setSeats(new Set(["005930"]), true);
    const withExpected = (atMs: number, price: number): BookState => ({ ...book(atMs), expected: { price, quantity: 10 } });
    feed.receiveMarket([
      { type: "book", symbol: "005930", venue: "combined", state: book(1) },
      { type: "book", symbol: "005930", venue: "combined", state: withExpected(2, 0) },
      { type: "book", symbol: "005930", venue: "krx", state: withExpected(3, 69_000) },
      { type: "book", symbol: "005930", venue: "nxt", state: withExpected(4, 69_500) },
      { type: "book", symbol: "005930", venue: "combined", state: withExpected(5, 71_000) },
      { type: "book", symbol: "005930", venue: "combined", state: withExpected(6, 71_100) },
    ]);
    expect(got.events).toEqual([
      { type: "subscribed", stream: ref },
      { type: "frame", stream: ref, frame: { kind: "snapshot", venue: "combined", symbol: 0, sequence: 1, body: { channel: "expected", data: { atMs: 5, price: 71_000, previousClose: 0 } } } },
      { type: "frame", stream: ref, frame: { kind: "delta", venue: "combined", symbol: 0, sequence: 2, body: { channel: "expected", data: { atMs: 6, price: 71_100, previousClose: 0 } } } },
    ]);
    expect(books.events.filter((event) => event.type === "frame")).toHaveLength(4);
  });

  test("index 채널은 combined에서 IndexState를 snapshot·delta·cache로 전달한다", async () => {
    const { feed } = rig();
    const ref: StreamRef = { channel: "index", venue: "combined", symbol: "IDX:001" };
    expect(engineCarries(ref)).toBe(true);
    const first = collect(feed, ref);
    feed.setSeats(new Set(["IDX:001"]), true);
    const i1: IndexState = { atMs: MIN, levelCenti: 254_321, changeCenti: 1_234, cumulativeVolume: 100_000 };
    const i2: IndexState = { atMs: MIN + 1_000, levelCenti: 254_500, changeCenti: null, cumulativeVolume: 120_000 };
    feed.receiveMarket([{ type: "index", symbol: "IDX:001", state: i1 }]);
    feed.receiveMarket([{ type: "index", symbol: "IDX:001", state: i2 }]);
    expect(first.events).toEqual([
      { type: "subscribed", stream: ref },
      { type: "frame", stream: ref, frame: { kind: "snapshot", venue: "combined", symbol: 0, sequence: 1, body: { channel: "index", data: i1 } } },
      { type: "frame", stream: ref, frame: { kind: "delta", venue: "combined", symbol: 0, sequence: 2, body: { channel: "index", data: i2 } } },
    ]);
    const second = collect(feed, ref);
    await flush();
    expect(second.events).toEqual([
      { type: "subscribed", stream: ref },
      { type: "frame", stream: ref, frame: { kind: "cache", venue: "combined", symbol: 0, sequence: 2, body: { channel: "index", data: { ...i2, changeCenti: 1_413 } } } },
    ]);
  });

  test("싣지 않는 채널과 거래소별 흐름은 unsupported_stream으로 거절한다", async () => {
    const { feed } = rig();
    for (const ref of [{ channel: "index", venue: "krx" }, { channel: "index", venue: "nxt" }, { channel: "vi", venue: "combined" }, { channel: "whales", venue: "combined" }, { channel: "trades", venue: "krx" }, { channel: "expected", venue: "krx" }, { channel: "expected", venue: "nxt" }] as const) {
      const got = collect(feed, { ...ref, symbol: "005930" });
      await flush();
      expect(got.events, `${ref.channel}|${ref.venue}`).toEqual([{ type: "rejected", stream: { ...ref, symbol: "005930" }, reason: "unsupported_stream" }]);
      expect(engineCarries(ref)).toBe(false);
    }
  });

  test("자리를 잃거나 풀이 멈추면 link live:false를, 다시 얻으면 subscribed와 새 snapshot을 보낸다", async () => {
    const { feed, setNow } = rig();
    const got = collect(feed, TRADES);
    feed.setSeats(new Set(["005930"]), true);
    setNow(MIN + 5_000);
    feed.setSeats(new Set(["005930"]), false);
    expect(got.events.at(-1)).toEqual({ type: "link", stream: TRADES, live: false, atMs: MIN + 5_000, cause: "source_interrupted" });
    feed.receiveMarket([{ type: "trades", symbol: "005930", venue: "combined", prints: [print(MIN, 70_000)] }]);
    expect(got.events.filter((event) => event.type === "frame")).toHaveLength(1);
    feed.setSeats(new Set(["005930"]), true);
    expect(got.events.slice(-2).map((event) => event.type)).toEqual(["subscribed", "frame"]);
    expect((got.events.at(-1) as { frame: { kind: string } }).frame.kind).toBe("snapshot");
    feed.setSeats(new Set(), true);
    expect(got.events.at(-1)).toMatchObject({ type: "link", live: false });
  });

  test("두 번째 구독자는 subscribed와 쌓인 캐시를 받는다", async () => {
    const { feed } = rig();
    const first = collect(feed, TRADES);
    feed.setSeats(new Set(["005930"]), true);
    feed.receiveMarket([{ type: "trades", symbol: "005930", venue: "combined", prints: [print(MIN, 70_000)] }]);
    const second = collect(feed, TRADES);
    await flush();
    expect(second.events.map((event) => event.type)).toEqual(["subscribed", "frame"]);
    expect(second.events[1]).toMatchObject({ frame: { kind: "cache", body: { channel: "trades", data: [{ price: 70_000 }] } } });
    first.stop();
    second.stop();
    feed.receiveMarket([{ type: "trades", symbol: "005930", venue: "combined", prints: [print(MIN, 70_100)] }]);
    const returned = collect(feed, TRADES);
    await flush();
    const cached = returned.events[1] as Extract<HubEvent, { type: "frame" }>;
    expect(cached.frame.kind).toBe("cache");
    expect((cached.frame.body as { data: TradePrint[] }).data.map((row) => row.price).sort()).toEqual([70_000, 70_100]);
  });

  test("보는 창이 없는 동안 자리를 잃으면 쌓인 값을 버리고, 다시 얻으면 새로 시작한다", async () => {
    const { feed } = rig();
    const left = collect(feed, TRADES);
    feed.setSeats(new Set(["005930"]), true);
    feed.receiveMarket([{ type: "trades", symbol: "005930", venue: "combined", prints: [print(MIN, 70_000)] }]);
    left.stop();
    feed.setSeats(new Set(), true);
    feed.setSeats(new Set(["005930"]), true);
    const returned = collect(feed, TRADES);
    await flush();
    expect(returned.events.at(-1)).toMatchObject({ frame: { kind: "snapshot", body: { channel: "trades", data: [] } } });
  });

  test("hubFeedRoute에 꽂으면 허브와 같은 FeedEvent가 나온다", async () => {
    const prints = [print(MIN, 70_000, "buy"), print(MIN + 1_000, 70_100, "sell")];
    const handlers: ((event: HubEvent) => void)[] = [];
    const hub: Pick<HubFeed, "subscribe"> = { subscribe: (_ref, handler) => (handlers.push(handler), () => undefined) };
    const viaHub: FeedEvent[] = [];
    hubFeedRoute(hub).subscribe({ symbol: "005930", kind: "trades" }, "s1", (event) => viaHub.push(event));
    const frame = (kind: "snapshot" | "delta", sequence: number, data: TradePrint[]) => handlers[0]!({ type: "frame", stream: TRADES, frame: { kind, venue: "combined", symbol: 1, sequence, body: { channel: "trades", data } } });
    handlers[0]!({ type: "subscribed", stream: TRADES });
    frame("snapshot", 1, []);
    frame("delta", 2, [prints[0]!]);
    frame("delta", 3, [prints[1]!]);

    const { feed } = rig();
    const viaEngine: FeedEvent[] = [];
    hubFeedRoute(feed).subscribe({ symbol: "005930", kind: "trades" }, "s1", (event) => viaEngine.push(event));
    await flush();
    feed.setSeats(new Set(["005930"]), true);
    feed.receiveMarket([{ type: "trades", symbol: "005930", venue: "combined", prints: [prints[0]!] }]);
    feed.receiveMarket([{ type: "trades", symbol: "005930", venue: "combined", prints: [prints[1]!] }]);
    expect(viaEngine).toEqual(viaHub);
    expect(viaEngine.map((event) => event.type)).toEqual(["feed_subscribed", "feed_trades", "feed_trades"]);
  });

  test.each(["1m", "3m", "5m", "10m", "15m", "30m", "60m", "D", "W", "M", "Q", "Y"] as const)("%s: 거래소별 봉에는 그 거래소 체결만, 통합 봉에는 모든 체결이 들어간다", async (period) => {
    const past: PastBars = (q) => Promise.resolve({ ...page(null), venue: q.venue, period });
    const { feed } = rig();
    const route = hubBarRoute(feed, pastSeed(past), () => MIN, past);
    const last = new Map<string, SubEvent>();
    for (const venue of ["combined", "krx", "nxt"] as const) {
      route.subscribe({ symbol: "005930", venue, period }, venue, (event) => {
        if (event.type !== "resync") last.set(venue, event);
      });
    }
    feed.setSeats(new Set(["005930"]), true);
    await flush();
    const on = (venue: TradePrint["venue"], afterMs: number, price: number): TradePrint => ({ ...print(MIN + afterMs, price), venue });
    feed.receiveMarket([{ type: "trades", symbol: "005930", venue: "combined", prints: [on("krx", 1_000, 100), on("nxt", 1_000, 200), on("unknown", 1_000, 300)] }]);
    await flush();
    feed.receiveMarket([{ type: "trades", symbol: "005930", venue: "combined", prints: [on("nxt", 2_000, 210), on("krx", 3_000, 90), on("unknown", 4_000, 400)] }]);
    await flush();
    const shown = (venue: string) => {
      const event = last.get(venue);
      return event?.type === "bar" || event?.type === "confirmed" ? event.bar : event?.type === "subscribed" ? event.current : null;
    };
    expect(shown("krx")).toMatchObject({ o: 100, h: 100, l: 90, c: 90, v: 6 });
    expect(shown("nxt")).toMatchObject({ o: 200, h: 210, l: 200, c: 210, v: 6 });
    expect(shown("combined")).toMatchObject({ o: 100, h: 400, l: 90, c: 400, v: 18 });
  });

  test("hubBarRoute에 꽂으면 진행 중 분봉이 허브처럼 subscribed·bar·confirmed로 나온다", async () => {
    const past: PastBars = () => Promise.resolve(page({ t: MIN / 1000, o: 100, h: 110, l: 95, c: 105, v: 1_000 }));
    const { feed } = rig();
    const events: SubEvent[] = [];
    const route = hubBarRoute(feed, pastSeed(past), () => MIN, past);
    barRouteWithFallback(route, route).subscribe({ symbol: "005930", venue: "combined", period: "1m" }, "b1", (event) => events.push(event));
    await flush();
    feed.setSeats(new Set(["005930"]), true);
    await flush();
    feed.receiveMarket([{ type: "trades", symbol: "005930", venue: "combined", prints: [print(MIN + 20_000, 120)] }]);
    await flush();
    feed.receiveMarket([{ type: "trades", symbol: "005930", venue: "combined", prints: [print(MIN + 60_000, 121)] }]);
    expect(events.map((event) => event.type)).toEqual(["subscribed", "bar", "confirmed", "bar"]);
    expect(events[0]).toMatchObject({ current: null });
    expect(events[1]).toMatchObject({ bar: { t: MIN / 1000, o: 100, h: 120, l: 95, c: 120, v: 1_003 } });
    expect(events[2]).toMatchObject({ bar: { t: MIN / 1000, h: 120 } });
  });
});
