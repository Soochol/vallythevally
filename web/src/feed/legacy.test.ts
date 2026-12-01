import { describe, expect, test } from "vitest";
import type { FeedEvent, SubEvent } from "../api/socket";
import type { MinuteBar } from "../api/generated/contract/MinuteBar";
import type { HubFeed } from "./client";
import { hubBarRoute, hubFeedRoute, legacyBook, legacyTrade, UNSEQUENCED_HUB_BAR } from "./legacy";
import type { HubEvent, StreamRef } from "./protocol";

const TRADES: StreamRef = { channel: "trades", venue: "krx", symbol: "005930" };

function fakeFeed() {
  const subs: { ref: StreamRef; handler: (event: HubEvent) => void; live: boolean }[] = [];
  const feed = {
    subscribe: (ref: StreamRef, handler: (event: HubEvent) => void) => {
      const sub = { ref, handler, live: true };
      subs.push(sub);
      return () => {
        sub.live = false;
      };
    },
  } as unknown as HubFeed;
  return { feed, subs };
}

const print = (price: number, side: "buy" | "sell" | "unknown", venue: "unknown" | "krx" | "nxt" = "unknown") => ({ atMs: 1_795_000_000_999, price, quantity: 4, side, venue }) as const;

describe("기존 창으로 넘기는 모양", () => {
  test("체결은 초 단위 시각과 매도 음수 수량으로 바꾼다", () => {
    expect(legacyTrade(print(70_100, "sell"), "krx")).toEqual({ t: 1_795_000_000, price: 70_100, qty: -4, venue: "krx", strength: null });
    expect(legacyTrade(print(70_100, "buy"), "combined")).toMatchObject({ qty: 4, venue: null });
    expect(legacyTrade(print(70_100, "unknown"), "nxt")).toMatchObject({ qty: 4, venue: "nxt" });
    expect(legacyTrade(print(70_100, "buy", "nxt"), "combined")).toMatchObject({ venue: "nxt" });
    expect(legacyTrade(print(70_100, "buy", "krx"), "combined")).toMatchObject({ venue: "krx" });
  });

  test("호가는 단 순서를 지키고 잔량 이름을 바꾼다", () => {
    expect(legacyBook({ atMs: 1_795_000_000_500, asks: [{ price: 2, quantity: 3 }], bids: [{ price: 1, quantity: 5 }], totalAskQuantity: 3, totalBidQuantity: 5, expected: null })).toEqual({
      t: 1_795_000_000,
      asks: [{ price: 2, qty: 3 }],
      bids: [{ price: 1, qty: 5 }],
      totalAskQty: 3,
      totalBidQty: 5,
      expected: null,
    });
  });
});

describe("허브 경로", () => {
  test("체결·호가만 맡고 나머지는 기존 소켓에 둔다", () => {
    const route = hubFeedRoute(fakeFeed().feed);
    expect(route.handles({ symbol: "005930", kind: "trades" })).toBe(true);
    expect(route.handles({ symbol: "005930", kind: "book", venue: "nxt" })).toBe(true);
    for (const kind of ["program", "brokers", "micro"] as const) expect(route.handles({ symbol: "005930", kind })).toBe(false);
  });

  test("첫 체결 스냅샷은 넘기지 않고, 그 뒤의 스냅샷은 빈틈으로 알린다", () => {
    const { feed, subs } = fakeFeed();
    const got: FeedEvent[] = [];
    const stop = hubFeedRoute(feed).subscribe({ symbol: "005930", kind: "trades", venue: "krx" }, "hub1", (event) => got.push(event));
    const [sub] = subs;
    expect(sub?.ref).toEqual(TRADES);
    const frame = (kind: "snapshot" | "delta", sequence: number) => sub!.handler({ type: "frame", stream: TRADES, frame: { kind, venue: "krx", symbol: 1, sequence, body: { channel: "trades", data: [print(70_000 + sequence, "buy")] } } });
    sub!.handler({ type: "subscribed", stream: TRADES });
    frame("snapshot", 1);
    frame("delta", 2);
    sub!.handler({ type: "link", stream: TRADES, live: false, atMs: 5_500 });
    frame("snapshot", 9);
    sub!.handler({ type: "rejected", stream: TRADES, reason: "subscription_limit" });
    expect(got).toEqual([
      { type: "feed_subscribed", sub: "hub1", kind: "trades" },
      { type: "feed_trades", sub: "hub1", seq: 2, trades: [legacyTrade(print(70_002, "buy"), "krx")] },
      { type: "feed_link", sub: "hub1", live: false, at: 5 },
      { type: "resync" },
      { type: "sub_error", sub: "hub1", code: "realtime_limit" },
    ]);
    stop();
    expect(sub?.live).toBe(false);
  });

  test("끊겼다 다시 구독되면 빈틈을 한 번만 알리고, 이어 받은 델타는 그대로 넘긴다", () => {
    const { feed, subs } = fakeFeed();
    const got: FeedEvent[] = [];
    hubFeedRoute(feed).subscribe({ symbol: "005930", kind: "trades", venue: "krx" }, "s9", (event) => got.push(event));
    const sub = subs[0]!;
    const frame = (kind: "snapshot" | "delta", sequence: number) => sub.handler({ type: "frame", stream: TRADES, frame: { kind, venue: "krx", symbol: 1, sequence, body: { channel: "trades", data: [print(70_000 + sequence, "buy")] } } });
    sub.handler({ type: "link", stream: TRADES, live: false, atMs: 1_000 });
    sub.handler({ type: "subscribed", stream: TRADES });
    frame("snapshot", 4);
    sub.handler({ type: "link", stream: TRADES, live: false, atMs: 2_000 });
    sub.handler({ type: "subscribed", stream: TRADES });
    frame("delta", 5);
    frame("snapshot", 9);
    expect(got.map((e) => e.type)).toEqual(["feed_link", "feed_subscribed", "resync", "feed_link", "feed_subscribed", "resync", "feed_trades", "resync"]);
  });
});

describe("호가의 예상 체결가", () => {
  test("허브 호가의 예상 체결가를 기존 창의 모양으로 옮긴다", () => {
    expect(legacyBook({ atMs: 0, asks: [], bids: [], totalAskQuantity: 0, totalBidQuantity: 0, expected: { price: 70_050, quantity: 321 } }).expected).toEqual({ price: 70_050, qty: 321 });
  });
});

const BASE = Date.UTC(2026, 11, 1, 0, 0, 0);
const minute = (n: number, close: number, volume = 1, open = close): MinuteBar => ({ startMs: BASE + n * 60_000, open, high: Math.max(open, close), low: Math.min(open, close), close, volume });

function barHarness(period: "1m" | "5m" | "D", venue: "krx" | null = "krx") {
  const { feed, subs } = fakeFeed();
  const got: SubEvent[] = [];
  const route = hubBarRoute(feed);
  const key = { symbol: "005930", venue, period } as const;
  const handled = route.handles(key);
  const stop = handled ? route.subscribe(key, "s9", (event) => got.push(event)) : () => {};
  const push = (kind: "snapshot" | "delta", coveredFromMs: number, bars: MinuteBar[]) =>
    subs[0]!.handler({ type: "frame", stream: subs[0]!.ref, frame: { kind, venue: "krx", symbol: 1, sequence: 1, body: { channel: "bars", data: { coveredFromMs, bars } } } });
  return { handled, got, push, subs, stop };
}

describe("허브 분봉으로 차트 봉 만들기", () => {
  test("분 주기만 허브로 받고 일봉 이상과 지수는 기존 소켓에 둔다", () => {
    expect(barHarness("5m").handled).toBe(true);
    expect(barHarness("D").handled).toBe(false);
    expect(barHarness("1m", null).handled).toBe(false);
    expect(barHarness("5m").subs[0]!.ref).toEqual({ channel: "bars", venue: "krx", symbol: "005930" });
  });

  test("받기 시작한 뒤에 열린 구간만 봉으로 보내고, 구간이 넘어가면 확정한다", () => {
    const { got, push } = barHarness("5m");
    push("snapshot", BASE + 2 * 60_000 + 500, [minute(2, 70_000, 3), minute(3, 70_100, 2)]);
    expect(got).toEqual([{ type: "subscribed", sub: "s9", seq: UNSEQUENCED_HUB_BAR, current: null }]);
    push("delta", BASE + 2 * 60_000 + 500, [minute(4, 70_200, 1)]);
    expect(got).toHaveLength(1);
    push("delta", BASE + 2 * 60_000 + 500, [minute(5, 70_300, 4, 70_250), minute(6, 70_150, 1)]);
    expect(got.slice(1)).toEqual([{ type: "bar", sub: "s9", seq: UNSEQUENCED_HUB_BAR, bar: { t: (BASE + 5 * 60_000) / 1000, o: 70_250, h: 70_300, l: 70_150, c: 70_150, v: 5 } }]);
    push("delta", BASE + 2 * 60_000 + 500, [minute(10, 70_400, 2)]);
    expect(got.slice(2)).toEqual([
      { type: "confirmed", sub: "s9", seq: UNSEQUENCED_HUB_BAR, bar: { t: (BASE + 5 * 60_000) / 1000, o: 70_250, h: 70_300, l: 70_150, c: 70_150, v: 5 } },
      { type: "bar", sub: "s9", seq: UNSEQUENCED_HUB_BAR, bar: { t: (BASE + 10 * 60_000) / 1000, o: 70_400, h: 70_400, l: 70_400, c: 70_400, v: 2 } },
    ]);
  });

  test("받기 시작 시각이 구간 시작보다 이르면 구독 답에 지금 봉을 싣는다", () => {
    const { got, push } = barHarness("1m");
    push("snapshot", BASE, [minute(0, 70_000, 3), minute(1, 70_100, 2)]);
    expect(got).toEqual([{ type: "subscribed", sub: "s9", seq: UNSEQUENCED_HUB_BAR, current: { t: (BASE + 60_000) / 1000, o: 70_100, h: 70_100, l: 70_100, c: 70_100, v: 2 } }]);
  });

  test("받기가 끊겨 범위가 새로 시작하면 그 구간은 보내지 않는다", () => {
    const { got, push } = barHarness("5m");
    push("snapshot", BASE, [minute(0, 70_000)]);
    push("delta", BASE + 3 * 60_000 + 10, [minute(3, 70_500, 9)]);
    expect(got.map((event) => event.type)).toEqual(["subscribed"]);
    push("delta", BASE + 3 * 60_000 + 10, [minute(5, 70_600)]);
    expect(got.slice(1)).toEqual([{ type: "bar", sub: "s9", seq: UNSEQUENCED_HUB_BAR, bar: { t: (BASE + 5 * 60_000) / 1000, o: 70_600, h: 70_600, l: 70_600, c: 70_600, v: 1 } }]);
  });

  test("이미 받은 뒤 스냅샷이 다시 오면 빈틈으로 알리고 처음부터 다시 만든다", () => {
    const { got, push } = barHarness("1m");
    push("snapshot", BASE, [minute(0, 70_000)]);
    push("snapshot", BASE, [minute(0, 70_000), minute(1, 70_100)]);
    expect(got.map((event) => event.type)).toEqual(["subscribed", "resync", "subscribed"]);
  });
});

