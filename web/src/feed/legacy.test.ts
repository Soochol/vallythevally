import { describe, expect, test } from "vitest";
import type { FeedEvent } from "../api/socket";
import type { HubFeed } from "./client";
import { hubFeedRoute, legacyBook, legacyTrade } from "./legacy";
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

const print = (price: number, side: "buy" | "sell" | "unknown") => ({ atMs: 1_795_000_000_999, price, quantity: 4, side }) as const;

describe("기존 창으로 넘기는 모양", () => {
  test("체결은 초 단위 시각과 매도 음수 수량으로 바꾼다", () => {
    expect(legacyTrade(print(70_100, "sell"), "krx")).toEqual({ t: 1_795_000_000, price: 70_100, qty: -4, venue: "krx", strength: null });
    expect(legacyTrade(print(70_100, "buy"), "combined")).toMatchObject({ qty: 4, venue: null });
    expect(legacyTrade(print(70_100, "unknown"), "nxt")).toMatchObject({ qty: 4, venue: "nxt" });
  });

  test("호가는 단 순서를 지키고 잔량 이름을 바꾼다", () => {
    expect(legacyBook({ atMs: 1_795_000_000_500, asks: [{ price: 2, quantity: 3 }], bids: [{ price: 1, quantity: 5 }], totalAskQuantity: 3, totalBidQuantity: 5 })).toEqual({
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
