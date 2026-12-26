import type { SeriesKey } from "../api/bars";
import { useServerCalendarStore } from "../api/serverMode";
import { describe, expect, test, vi } from "vitest";
import type { FeedEvent, SubEvent } from "./marketSocket";
import type { MinuteBar } from "../api/generated/contract/MinuteBar";
import type { Bar } from "../api/generated/Bar";
import { EMPTY_BROKER_STATE, reduceBrokers, type BrokerState } from "../features/brokers/model";
import type { HubFeed } from "./client";
import { EngineFeed } from "./direct/engineFeed";
import { createConnectedFeedHarness } from "./feedTestHarness";
import { bucketOf, combinedBarsOnly, hubBarRoute, hubFeedRoute, legacyAfterHours, legacyBook, legacyBrokers, legacyProgramRow, legacyTrade, periodStartMs, recoverAppendSnapshot, UNSEQUENCED_HUB_BAR } from "./hubRoutes";
import { RECONNECT_DELAYS_MS, type HubEvent, type StreamRef } from "./protocol";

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

const print = (
  price: number,
  side: "buy" | "sell" | "unknown",
  venue: "unknown" | "krx" | "nxt" = "unknown",
  strengthCenti?: number,
  sameTimeRatioCenti?: number,
) =>
  ({
    atMs: 1_795_000_000_999,
    price,
    quantity: 4,
    side,
    venue,
    ...(strengthCenti === undefined ? {} : { strengthCenti }),
    ...(sameTimeRatioCenti === undefined ? {} : { sameTimeRatioCenti }),
  }) as const;

describe("기존 창으로 넘기는 모양", () => {
  test("체결은 초 단위 시각과 매도 음수 수량, 체결강도, 동시간비로 바꾼다", () => {
    expect(legacyTrade(print(70_100, "sell"), "krx")).toEqual({ t: 1_795_000_000, price: 70_100, qty: -4, venue: "krx", strength: null });
    expect(legacyTrade(print(70_100, "buy", "krx", 11_234, 9_395), "combined")).toEqual({
      t: 1_795_000_000,
      price: 70_100,
      qty: 4,
      venue: "krx",
      strength: 112.34,
      sameTimeRatio: 93.95,
    });
    expect(legacyTrade(print(70_100, "buy"), "combined")).toMatchObject({ qty: 4, venue: null, strength: null });
    expect(legacyTrade(print(70_100, "unknown"), "nxt")).toMatchObject({ qty: 4, venue: "nxt" });
    expect(legacyTrade(print(70_100, "buy", "nxt"), "combined")).toMatchObject({ venue: "nxt" });
    expect(legacyTrade(print(70_100, "buy", "krx"), "combined")).toMatchObject({ venue: "krx" });
  });

  test("호가는 단 순서를 지키고 잔량 이름을 바꾸며 extractedRange는 있을 때만 넘긴다", () => {
    const plain = legacyBook({ atMs: 1_795_000_000_500, asks: [{ price: 2, quantity: 3 }], bids: [{ price: 1, quantity: 5 }], totalAskQuantity: 3, totalBidQuantity: 5, expected: null });
    expect(plain).toEqual({
      t: 1_795_000_000,
      asks: [{ price: 2, qty: 3 }],
      bids: [{ price: 1, qty: 5 }],
      totalAskQty: 3,
      totalBidQty: 5,
      expected: null,
    });
    expect("extractedRange" in plain).toBe(false);

    expect(
      legacyBook({
        atMs: 1_795_000_000_500,
        asks: [{ price: 2, quantity: 3 }],
        bids: [{ price: 1, quantity: 5 }],
        totalAskQuantity: 3,
        totalBidQuantity: 5,
        expected: null,
        extractedRange: { maxAsk: 10, minBid: 1 },
      }),
    ).toEqual({
      t: 1_795_000_000,
      asks: [{ price: 2, qty: 3 }],
      bids: [{ price: 1, qty: 5 }],
      totalAskQty: 3,
      totalBidQty: 5,
      expected: null,
      extractedRange: { maxAsk: 10, minBid: 1 },
    });
  });

  test("프로그램 한 줄은 초 단위 시각과 백만 원 금액으로 바꾼다", () => {
    expect(
      legacyProgramRow({
        atMs: 1_795_000_003_900,
        price: 71_500,
        sellQty: 1_000,
        sellAmountMw: 71,
        buyQty: 2_500,
        buyAmountMw: 178,
        netQty: 1_500,
        netQtyChange: 300,
        netAmountMw: 107,
        netAmountChangeMw: 21,
      }),
    ).toEqual({
      t: 1_795_000_003,
      price: 71_500,
      sellQty: 1_000,
      sellAmount: 71,
      buyQty: 2_500,
      buyAmount: 178,
      netQty: 1_500,
      netQtyChange: 300,
      netAmount: 107,
      netAmountChange: 21,
    });
    expect(
      legacyProgramRow({
        atMs: 1_795_000_004_000,
        price: null,
        sellQty: 0,
        sellAmountMw: 0,
        buyQty: 0,
        buyAmountMw: 0,
        netQty: -5,
        netQtyChange: -5,
        netAmountMw: -1,
        netAmountChangeMw: -1,
      }).price,
    ).toBeNull();
  });

  test("거래원은 누적·변동 수량 이름을 바꾸고 null 외국인 추정치는 생략한다", () => {
    expect(
      legacyBrokers({
        atMs: 1_795_000_005_800,
        sells: [{ code: "001", name: "한국투자", cumulativeQty: 100, changeQty: -10 }],
        buys: [{ code: "002", name: "키움증권", cumulativeQty: 250, changeQty: 40 }],
        foreignNet: 500,
        foreignChange: -20,
      }),
    ).toEqual({
      t: 1_795_000_005,
      sells: [{ code: "001", name: "한국투자", qty: 100, qtyChange: -10 }],
      buys: [{ code: "002", name: "키움증권", qty: 250, qtyChange: 40 }],
      foreignEstNetQty: 500,
      foreignEstNetChange: -20,
    });
    const withoutForeign = legacyBrokers({
      atMs: 1_795_000_005_000,
      sells: [],
      buys: [],
      foreignNet: null,
      foreignChange: null,
    });
    expect(withoutForeign).toEqual({ t: 1_795_000_005, sells: [], buys: [] });
    expect("foreignEstNetQty" in withoutForeign).toBe(false);
    expect("foreignEstNetChange" in withoutForeign).toBe(false);
  });

  test("시간외 잔량은 초 단위 시각과 매도·매수 잔량으로 바꾼다", () => {
    expect(legacyAfterHours({ atMs: 1_795_000_006_700, totalAsk: 12_345, totalBid: 67_890 })).toEqual({
      t: 1_795_000_006,
      askQty: 12_345,
      bidQty: 67_890,
    });
  });
});

describe("허브 경로", () => {
  test("체결·호가·프로그램·거래원을 맡고 나머지는 기존 소켓에 둔다", () => {
    const route = hubFeedRoute(fakeFeed().feed);
    expect(route.handles({ symbol: "005930", kind: "trades" })).toBe(true);
    expect(route.handles({ symbol: "005930", kind: "book", venue: "nxt" })).toBe(true);
    expect(route.handles({ symbol: "005930", kind: "program" })).toBe(true);
    expect(route.handles({ symbol: "005930", kind: "brokers" })).toBe(true);
    expect(route.handles({ symbol: "005930", kind: "micro" })).toBe(false);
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
      { type: "feed_link", sub: "hub1", live: false, at: 5, cause: "source_interrupted" },
      { type: "resync", cause: "snapshot_resync" },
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

  test("프로그램은 통합 채널로 구독하고 첫 스냅샷을 건너뛴 뒤 델타 줄마다 feed_program을 낸다", () => {
    const { feed, subs } = fakeFeed();
    const got: FeedEvent[] = [];
    const stop = hubFeedRoute(feed).subscribe({ symbol: "005930", kind: "program", venue: "krx" }, "p1", (event) => got.push(event));
    const [sub] = subs;
    expect(sub?.ref).toEqual({ channel: "program", venue: "combined", symbol: "005930" });
    const row = (sec: number, netQty: number) => ({
      atMs: sec * 1_000,
      price: 70_000,
      sellQty: 10,
      sellAmountMw: 1,
      buyQty: 10 + netQty,
      buyAmountMw: 2,
      netQty,
      netQtyChange: netQty,
      netAmountMw: 1,
      netAmountChangeMw: 1,
    });
    const send = (kind: "snapshot" | "delta", sequence: number, rows: ReturnType<typeof row>[]) =>
      sub!.handler({ type: "frame", stream: sub!.ref, frame: { kind, venue: "combined", symbol: 7, sequence, body: { channel: "program", data: rows } } });
    sub!.handler({ type: "subscribed", stream: sub!.ref });
    send("snapshot", 1, [row(10, 5)]);
    send("delta", 2, [row(11, 7), row(12, 9)]);
    send("snapshot", 5, [row(15, 20)]);
    sub!.handler({ type: "rejected", stream: sub!.ref, reason: "unsupported_stream" });
    expect(got).toEqual([
      { type: "feed_subscribed", sub: "p1", kind: "program" },
      { type: "feed_program", sub: "p1", row: legacyProgramRow(row(11, 7)) },
      { type: "feed_program", sub: "p1", row: legacyProgramRow(row(12, 9)) },
      { type: "resync", cause: "snapshot_resync" },
      { type: "sub_error", sub: "p1", code: "bad_request" },
    ]);
    stop();
    expect(sub?.live).toBe(false);
  });

  test("거래원은 통합 채널로 구독하고 스냅샷과 델타 모두 feed_brokers로 낸다", () => {
    const { feed, subs } = fakeFeed();
    const got: FeedEvent[] = [];
    const stop = hubFeedRoute(feed).subscribe({ symbol: "005930", kind: "brokers" }, "b1", (event) => got.push(event));
    const [sub] = subs;
    expect(sub?.ref).toEqual({ channel: "brokers", venue: "combined", symbol: "005930" });
    const state = { atMs: 1_795_000_010_000, sells: [], buys: [{ code: "001", name: "키움", cumulativeQty: 50, changeQty: 10 }], foreignNet: 120, foreignChange: 20 };
    sub!.handler({ type: "subscribed", stream: sub!.ref });
    sub!.handler({ type: "frame", stream: sub!.ref, frame: { kind: "snapshot", venue: "combined", symbol: 8, sequence: 1, body: { channel: "brokers", data: state } } });
    sub!.handler({ type: "frame", stream: sub!.ref, frame: { kind: "delta", venue: "combined", symbol: 8, sequence: 2, body: { channel: "brokers", data: { ...state, atMs: 1_795_000_011_000 } } } });
    expect(got).toEqual([
      { type: "feed_subscribed", sub: "b1", kind: "brokers" },
      { type: "feed_brokers", sub: "b1", brokers: legacyBrokers(state) },
      { type: "feed_brokers", sub: "b1", brokers: legacyBrokers({ ...state, atMs: 1_795_000_011_000 }) },
    ]);
    stop();
    expect(sub?.live).toBe(false);
  });

  test("NXT가 아닌 호가 구독은 시간외 잔량 스트림을 함께 구독하고 해지 시 함께 내린다", () => {
    const { feed, subs } = fakeFeed();
    const got: FeedEvent[] = [];
    const stop = hubFeedRoute(feed).subscribe({ symbol: "005930", kind: "book", venue: "krx" }, "k1", (event) => got.push(event));
    expect(subs.map((s) => s.ref)).toEqual([
      { channel: "book", venue: "krx", symbol: "005930" },
      { channel: "after_hours", venue: "combined", symbol: "005930" },
    ]);
    const [bookSub, afterSub] = subs;
    bookSub!.handler({ type: "subscribed", stream: bookSub!.ref });
    afterSub!.handler({ type: "subscribed", stream: afterSub!.ref });
    afterSub!.handler({ type: "rejected", stream: afterSub!.ref, reason: "unsupported_stream" });
    afterSub!.handler({ type: "link", stream: afterSub!.ref, live: false, atMs: 1_000 });
    afterSub!.handler({ type: "frame", stream: afterSub!.ref, frame: { kind: "snapshot", venue: "combined", symbol: 9, sequence: 1, body: { channel: "after_hours", data: { atMs: 2_500, totalAsk: 300, totalBid: 700 } } } });
    expect(got).toEqual([
      { type: "feed_subscribed", sub: "k1", kind: "book" },
      { type: "feed_after_hours", sub: "k1", totals: { t: 2, askQty: 300, bidQty: 700 } },
    ]);
    stop();
    expect(subs.every((s) => !s.live)).toBe(true);
  });

  test("NXT 호가 구독은 시간외 잔량 스트림을 구독하지 않는다", () => {
    const { feed, subs } = fakeFeed();
    const stop = hubFeedRoute(feed).subscribe({ symbol: "005930", kind: "book", venue: "nxt" }, "n1", () => {});
    expect(subs.map((s) => s.ref)).toEqual([{ channel: "book", venue: "nxt", symbol: "005930" }]);
    stop();
  });

  test("connection_limit 사유가 붙은 link 이벤트는 feed_link.reason으로 그대로 전달한다", () => {
    const { feed, subs } = fakeFeed();
    const got: FeedEvent[] = [];
    hubFeedRoute(feed).subscribe({ symbol: "005930", kind: "trades", venue: "krx" }, "c1", (event) => got.push(event));
    const sub = subs[0]!;
    sub.handler({ type: "link", stream: TRADES, live: false, atMs: 12_900, reason: "connection_limit" });
    sub.handler({ type: "subscribed", stream: TRADES });
    expect(got).toEqual([
      { type: "feed_link", sub: "c1", live: false, at: 12, reason: "connection_limit", cause: "source_interrupted" },
      { type: "feed_subscribed", sub: "c1", kind: "trades" },
      { type: "resync", cause: "source_interrupted" },
    ]);
  });

  test("link cause는 feed_link와 재구독 resync에 그대로 이어지고 스냅샷 재동기화는 snapshot_resync를 낸다", () => {
    const { feed, subs } = fakeFeed();
    const got: FeedEvent[] = [];
    hubFeedRoute(feed).subscribe({ symbol: "005930", kind: "trades", venue: "krx" }, "cause1", (event) => got.push(event));
    const sub = subs[0]!;
    const frame = (kind: "snapshot" | "delta", sequence: number) =>
      sub.handler({ type: "frame", stream: TRADES, frame: { kind, venue: "krx", symbol: 1, sequence, body: { channel: "trades", data: [print(70_000 + sequence, "buy")] } } });
    sub.handler({ type: "subscribed", stream: TRADES });
    frame("snapshot", 1);
    sub.handler({ type: "link", stream: TRADES, live: false, atMs: 10_000, cause: "socket_close" });
    sub.handler({ type: "subscribed", stream: TRADES });
    frame("snapshot", 2);
    sub.handler({ type: "link", stream: TRADES, live: false, atMs: 11_000, cause: "source_interrupted" });
    sub.handler({ type: "link", stream: TRADES, live: true, atMs: 12_000 });
    frame("snapshot", 3);
    expect(got).toEqual([
      { type: "feed_subscribed", sub: "cause1", kind: "trades" },
      { type: "feed_link", sub: "cause1", live: false, at: 10, cause: "socket_close" },
      { type: "feed_subscribed", sub: "cause1", kind: "trades" },
      { type: "resync", cause: "socket_close" },
      { type: "feed_link", sub: "cause1", live: false, at: 11, cause: "source_interrupted" },
      { type: "feed_link", sub: "cause1", live: true, at: 12 },
      { type: "resync", cause: "snapshot_resync" },
    ]);
  });
});

describe("호가의 예상 체결가", () => {
  test("허브 호가의 예상 체결가를 기존 창의 모양으로 옮긴다", () => {
    expect(legacyBook({ atMs: 0, asks: [], bids: [], totalAskQuantity: 0, totalBidQuantity: 0, expected: { price: 70_050, quantity: 321 } }).expected).toEqual({ price: 70_050, qty: 321 });
  });
});

const BASE = Date.UTC(2026, 11, 1, 0, 0, 0);
const minute = (n: number, close: number, volume = 1, open = close): MinuteBar => ({ startMs: BASE + n * 60_000, open, high: Math.max(open, close), low: Math.min(open, close), close, volume });

function barHarness(period: "1m" | "5m" | "D", venue: SeriesKey["venue"] = "combined") {
  const { feed, subs } = fakeFeed();
  const got: SubEvent[] = [];
  const route = hubBarRoute(feed);
  const key = { symbol: "005930", venue, period } as const;
  const handled = route.handles(key);
  const stop = handled ? route.subscribe(key, "s9", (event) => got.push(event)) : () => {};
  const push = (kind: "snapshot" | "delta", coveredFromMs: number, bars: MinuteBar[]) =>
    subs[0]!.handler({ type: "frame", stream: subs[0]!.ref, frame: { kind, venue: "combined", symbol: 1, sequence: 1, body: { channel: "bars", data: { coveredFromMs, bars } } } });
  return { handled, got, push, subs, stop, route };
}

const at = (minuteIndex: number) => (BASE + minuteIndex * 60_000) / 1000;

describe("허브 분봉으로 차트 봉 만들기", () => {
  test("통합·KRX·NXT의 분·일 이상 주기를 허브로 받고 지수는 맡지 않는다", () => {
    expect(barHarness("5m").handled).toBe(true);
    expect(barHarness("D").handled).toBe(true);
    expect(barHarness("1m", "krx").handled).toBe(true);
    expect(barHarness("D", "nxt").handled).toBe(true);
    expect(barHarness("1m", "nxt").subs[0]!.ref).toEqual({ channel: "bars", venue: "nxt", symbol: "005930" });
    expect(barHarness("1m", null).handled).toBe(false);
    expect(barHarness("5m").subs[0]!.ref).toEqual({ channel: "bars", venue: "combined", symbol: "005930" });
  });

  test("로컬 모드 경로는 통합 봉만 맡는다", () => {
    const local = combinedBarsOnly({ handles: () => true, subscribe: () => () => {} });
    expect((["combined", "krx", "nxt", null] as const).map((venue) => local.handles({ symbol: "005930", venue, period: "1m" }))).toEqual([true, false, false, false]);
  });

  test("받기 시작한 뒤에 열린 구간만 봉으로 보내고, 구간이 넘어가면 확정한다", () => {
    const { got, push } = barHarness("5m");
    push("snapshot", BASE + 4 * 60_000 + 500, [minute(4, 70_200, 1)]);
    push("delta", BASE + 4 * 60_000 + 500, [minute(5, 70_300, 4, 70_250), minute(6, 70_150, 1)]);
    push("delta", BASE + 4 * 60_000 + 500, [minute(10, 70_400, 2)]);
    const bar5 = { t: at(5), o: 70_250, h: 70_300, l: 70_150, c: 70_150, v: 5 };
    expect(got.slice(-3)).toEqual([
      { type: "subscribed", sub: "s9", seq: UNSEQUENCED_HUB_BAR, current: bar5 },
      { type: "confirmed", sub: "s9", seq: UNSEQUENCED_HUB_BAR, bar: bar5 },
      { type: "bar", sub: "s9", seq: UNSEQUENCED_HUB_BAR, bar: { t: at(10), o: 70_400, h: 70_400, l: 70_400, c: 70_400, v: 2 } },
    ]);
  });

  test("받기 시작 시각이 구간 시작보다 이르면 구독 답에 지금 봉을 싣는다", () => {
    const { got, push } = barHarness("1m");
    push("snapshot", BASE, [minute(0, 70_000, 3), minute(1, 70_100, 2)]);
    expect(got).toEqual([{ type: "subscribed", sub: "s9", seq: UNSEQUENCED_HUB_BAR, current: { t: at(1), o: 70_100, h: 70_100, l: 70_100, c: 70_100, v: 2 } }]);
  });

  test("체결이 없던 구간을 건너뛰어도 앞 봉을 확정한 뒤 새 봉을 보낸다", () => {
    const { got, push } = barHarness("1m");
    push("snapshot", BASE, [minute(3, 70_000, 3)]);
    push("delta", BASE, [minute(5, 70_100, 1)]);
    expect(got.map((event) => event.type)).toEqual(["subscribed", "confirmed", "bar"]);
    expect(got[1]).toMatchObject({ bar: { t: at(3) } });
  });

  test("한 프레임이 여러 구간을 건너뛰면 사이 봉도 차례로 확정한다", () => {
    const { got, push } = barHarness("1m");
    push("snapshot", BASE, [minute(3, 70_000, 3)]);
    push("delta", BASE, [minute(6, 70_300), minute(4, 70_100), minute(5, 70_200)]);
    expect(got.map((event) => [event.type, "bar" in event ? event.bar.t : null])).toEqual([
      ["subscribed", null],
      ["confirmed", at(3)],
      ["confirmed", at(4)],
      ["confirmed", at(5)],
      ["bar", at(6)],
    ]);
  });

  test("미완성 구간에서 넘어가면 차트가 REST로 다시 읽게 하고 새 구간부터 받는다", () => {
    const { got, push } = barHarness("5m");
    push("snapshot", BASE + 2 * 60_000 + 500, [minute(2, 70_000, 3)]);
    expect(got).toEqual([{ type: "subscribed", sub: "s9", seq: UNSEQUENCED_HUB_BAR, current: null }]);
    push("delta", BASE + 2 * 60_000 + 500, [minute(5, 70_100, 1)]);
    expect(got.slice(1)).toEqual([{ type: "resync" }, { type: "subscribed", sub: "s9", seq: UNSEQUENCED_HUB_BAR, current: { t: at(5), o: 70_100, h: 70_100, l: 70_100, c: 70_100, v: 1 } }]);
  });

  test("받기가 끊겨 범위가 새로 시작하면 다시 읽게 하고 그 구간은 보내지 않는다", () => {
    const { got, push } = barHarness("5m");
    push("snapshot", BASE, [minute(0, 70_000)]);
    push("delta", BASE + 3 * 60_000 + 10, [minute(3, 70_500, 9)]);
    expect(got.map((event) => event.type)).toEqual(["subscribed", "resync", "subscribed"]);
    expect(got[2]).toMatchObject({ current: null });
    push("delta", BASE + 3 * 60_000 + 10, [minute(5, 70_600)]);
    expect(got.slice(3).map((event) => event.type)).toEqual(["resync", "subscribed"]);
    expect(got[4]).toMatchObject({ current: { t: at(5), c: 70_600 } });
  });

  test("이미 받은 뒤 스냅샷이 다시 오면 빈틈으로 알리고 처음부터 다시 만든다", () => {
    const { got, push } = barHarness("1m");
    push("snapshot", BASE, [minute(0, 70_000)]);
    push("snapshot", BASE, [minute(0, 70_000), minute(1, 70_100)]);
    expect(got.map((event) => event.type)).toEqual(["subscribed", "resync", "subscribed"]);
  });

  test("같은 종목의 두 번째 칸은 쌓인 분봉으로 시작하고, 마지막 칸이 닫혀야 허브 구독을 내린다", () => {
    const { push, subs, route, stop } = barHarness("1m");
    push("snapshot", BASE, [minute(0, 70_000, 2), minute(1, 70_100, 3), minute(2, 70_200, 1)]);
    const second: SubEvent[] = [];
    const stopSecond = route.subscribe({ symbol: "005930", venue: "combined", period: "5m" }, "s10", (event) => second.push(event));
    expect(subs).toHaveLength(1);
    expect(second).toEqual([{ type: "subscribed", sub: "s10", seq: UNSEQUENCED_HUB_BAR, current: { t: at(0), o: 70_000, h: 70_200, l: 70_000, c: 70_200, v: 6 } }]);
    stop();
    expect(subs[0]!.live).toBe(true);
    stopSecond();
    expect(subs[0]!.live).toBe(false);
  });
});

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const KST_DAY = BASE - 9 * 3_600_000;
const DAY = 86_400_000;

function dayHarness(period: "D" | "W", seeds: (Bar | null | Error)[], nowMs: number) {
  const { feed, subs } = fakeFeed();
  const got: SubEvent[] = [];
  const fetched: number[] = [];
  let clock = nowMs;
  const pending: (() => void)[] = [];
  const route = hubBarRoute(
    feed,
    () => {
      fetched.push(clock);
      const seed = seeds.shift() ?? null;
      return new Promise<Bar | null>((resolve, reject) => pending.push(() => (seed instanceof Error ? reject(seed) : resolve(seed))));
    },
    () => clock,
  );
  const stop = route.subscribe({ symbol: "005930", venue: "combined", period }, "d1", (event) => got.push(event));
  const push = (kind: "snapshot" | "delta", coveredFromMs: number, bars: MinuteBar[]) =>
    subs[0]!.handler({ type: "frame", stream: subs[0]!.ref, frame: { kind, venue: "combined", symbol: 1, sequence: 1, body: { channel: "bars", data: { coveredFromMs, bars } } } });
  const settle = async () => {
    while (pending.length > 0) pending.shift()!();
    await flush();
  };
  return { got, push, settle, fetched, stop, setNow: (ms: number) => (clock = ms) };
}

describe("허브 분봉으로 일봉 이상 만들기", () => {
  test("구간 시작은 KST 날·월요일·달·분기·해 첫날 자정이다", () => {
    const tuesday = BASE + 60_000;
    expect(periodStartMs("D", tuesday)).toBe(KST_DAY);
    expect(periodStartMs("W", tuesday)).toBe(KST_DAY - DAY);
    expect(periodStartMs("M", tuesday)).toBe(KST_DAY);
    expect(periodStartMs("Q", tuesday)).toBe(Date.UTC(2026, 9, 1) - 9 * 3_600_000);
    expect(periodStartMs("Y", tuesday)).toBe(Date.UTC(2026, 0, 1) - 9 * 3_600_000);
    expect(periodStartMs("D", KST_DAY - 1)).toBe(KST_DAY - DAY);
    expect(periodStartMs("W", KST_DAY + 5 * DAY + 3_600_000)).toBe(KST_DAY - DAY);
    expect(periodStartMs("W", KST_DAY + 6 * DAY)).toBe(KST_DAY + 6 * DAY);
  });

  test("REST 진행 중 봉을 시드로 받고 받은 분부터의 허브 분봉을 더한다", async () => {
    const seed: Bar = { t: KST_DAY / 1000, o: 69_000, h: 70_500, l: 68_800, c: 70_000, v: 1_000 };
    const { got, push, settle, fetched } = dayHarness("D", [seed], BASE + 3 * 60_000 + 20_000);
    push("snapshot", BASE, [minute(2, 70_000, 5), minute(3, 70_100, 7)]);
    expect(got).toEqual([]);
    await settle();
    expect(fetched).toEqual([BASE + 3 * 60_000 + 20_000]);
    expect(got).toEqual([{ type: "subscribed", sub: "d1", seq: UNSEQUENCED_HUB_BAR, current: { t: KST_DAY / 1000, o: 69_000, h: 70_500, l: 68_800, c: 70_100, v: 1_007 } }]);
    push("delta", BASE, [minute(4, 70_900, 3, 70_100)]);
    expect(got.at(-1)).toEqual({ type: "bar", sub: "d1", seq: UNSEQUENCED_HUB_BAR, bar: { t: KST_DAY / 1000, o: 69_000, h: 70_900, l: 68_800, c: 70_900, v: 1_010 } });
    push("delta", BASE, [minute(4, 70_900, 3, 70_100)]);
    expect(got).toHaveLength(2);
  });

  test("시드에 실제 거래대금이 있으면 그 뒤 분봉의 종가 × 거래량을 더해 이어 간다", async () => {
    const daySeed: Bar = { t: KST_DAY / 1000, o: 69_000, h: 70_500, l: 68_800, c: 70_000, v: 1_000, a: 65_000_000 };
    const weekSeed: Bar = { ...daySeed, t: (KST_DAY - DAY) / 1000 };
    const daily = dayHarness("D", [daySeed], BASE);
    const weekly = dayHarness("W", [weekSeed], BASE);
    for (const { push, settle } of [daily, weekly]) {
      push("snapshot", BASE, [minute(0, 70_000, 5)]);
      await settle();
      push("delta", BASE, [minute(1, 70_100, 7)]);
      push("delta", BASE, [{ ...minute(0, 71_000, 2), startMs: BASE + DAY }]);
    }
    const firstDay = 65_000_000 + 70_000 * 5 + 70_100 * 7;
    expect(daily.got[0]).toMatchObject({ type: "subscribed", current: { a: 65_350_000 } });
    expect(daily.got.at(-2)).toMatchObject({ type: "confirmed", bar: { v: 1_012, a: firstDay } });
    expect(weekly.got.at(-1)).toMatchObject({ type: "bar", bar: { v: 1_014, a: firstDay + 71_000 * 2 } });
  });

  test("시드는 허브의 받기 범위를 안 뒤에 받고, 기준은 지금·받기 시작·마지막 분봉 가운데 가장 늦은 때다", async () => {
    const seed: Bar = { t: KST_DAY / 1000, o: 69_000, h: 70_500, l: 68_800, c: 70_000, v: 1_000 };
    const { got, push, settle, fetched } = dayHarness("D", [seed], BASE);
    await settle();
    expect(fetched).toEqual([]);
    push("snapshot", BASE + 2 * 60_000 + 30_000, [minute(2, 70_000, 5)]);
    await settle();
    expect(fetched).toEqual([BASE]);
    push("delta", BASE + 2 * 60_000 + 30_000, [minute(5, 70_200, 4)]);
    expect(got).toEqual([
      { type: "subscribed", sub: "d1", seq: UNSEQUENCED_HUB_BAR, current: { t: KST_DAY / 1000, o: 69_000, h: 70_500, l: 68_800, c: 70_000, v: 1_005 } },
      { type: "bar", sub: "d1", seq: UNSEQUENCED_HUB_BAR, bar: { t: KST_DAY / 1000, o: 69_000, h: 70_500, l: 68_800, c: 70_200, v: 1_009 } },
    ]);
  });

  test("지난 구간의 REST 봉은 시드로 쓰지 않고 오늘 분봉으로 새 봉을 연다", async () => {
    const stale: Bar = { t: (KST_DAY - DAY) / 1000, o: 1, h: 1, l: 1, c: 1, v: 1 };
    const { got, push, settle } = dayHarness("D", [stale], BASE - 60 * 60_000);
    push("snapshot", BASE - 2 * 60 * 60_000, []);
    await settle();
    expect(got).toEqual([{ type: "subscribed", sub: "d1", seq: UNSEQUENCED_HUB_BAR, current: null }]);
    push("delta", BASE - 2 * 60 * 60_000, [minute(0, 70_000, 2)]);
    expect(got.at(-1)).toEqual({ type: "bar", sub: "d1", seq: UNSEQUENCED_HUB_BAR, bar: { t: KST_DAY / 1000, o: 70_000, h: 70_000, l: 70_000, c: 70_000, v: 2 } });
  });

  test("날이 바뀌면 일봉은 확정하고 새 봉을 열며, 주봉은 같은 주 안에서 이어 쌓는다", async () => {
    const daySeed: Bar = { t: KST_DAY / 1000, o: 69_000, h: 70_000, l: 69_000, c: 70_000, v: 10 };
    const weekSeed: Bar = { t: (KST_DAY - DAY) / 1000, o: 68_000, h: 70_000, l: 67_000, c: 70_000, v: 100 };
    const nextDay = (n: number, close: number, volume: number) => ({ ...minute(n, close, volume), startMs: BASE + DAY + n * 60_000 });
    const daily = dayHarness("D", [daySeed], BASE);
    const weekly = dayHarness("W", [weekSeed], BASE);
    for (const harness of [daily, weekly]) {
      harness.push("snapshot", BASE, [minute(0, 70_000, 1)]);
      await harness.settle();
      harness.push("delta", BASE, [nextDay(0, 71_000, 2)]);
    }
    expect(daily.got.slice(1)).toEqual([
      { type: "confirmed", sub: "d1", seq: UNSEQUENCED_HUB_BAR, bar: { t: KST_DAY / 1000, o: 69_000, h: 70_000, l: 69_000, c: 70_000, v: 11 }, incomplete: true },
      { type: "bar", sub: "d1", seq: UNSEQUENCED_HUB_BAR, bar: { t: (KST_DAY + DAY) / 1000, o: 71_000, h: 71_000, l: 71_000, c: 71_000, v: 2 } },
    ]);
    expect(weekly.got.slice(1)).toEqual([{ type: "bar", sub: "d1", seq: UNSEQUENCED_HUB_BAR, bar: { t: (KST_DAY - DAY) / 1000, o: 68_000, h: 71_000, l: 67_000, c: 71_000, v: 103 } }]);
  });

  test("시드를 못 받으면 잠시 뒤 다시 받고, 칸이 닫힌 뒤 온 시드는 버린다", async () => {
    const seed: Bar = { t: KST_DAY / 1000, o: 69_000, h: 70_000, l: 69_000, c: 70_000, v: 10 };
    const { got, push, settle, fetched, setNow, stop } = dayHarness("D", [new Error("down"), seed], BASE);
    push("snapshot", BASE, [minute(0, 70_000, 1)]);
    await settle();
    expect(fetched).toEqual([BASE]);
    setNow(BASE + 31_000);
    push("delta", BASE, [minute(0, 70_000, 1)]);
    expect(fetched).toEqual([BASE, BASE + 31_000]);
    stop();
    await settle();
    expect(got).toEqual([]);
  });

  test("구독 중에 받기가 다시 시작되면 다시 읽게 하고 새 시드로 다시 구독한다", async () => {
    const seed: Bar = { t: KST_DAY / 1000, o: 69_000, h: 70_000, l: 69_000, c: 70_000, v: 10 };
    const { got, push, settle, fetched, setNow } = dayHarness("D", [seed, { ...seed, v: 20 }], BASE);
    push("snapshot", BASE, [minute(0, 70_000, 1)]);
    await settle();
    setNow(BASE + 10 * 60_000);
    push("snapshot", BASE + 9 * 60_000, [minute(9, 70_100, 2)]);
    await settle();
    expect(got.map((event) => event.type)).toEqual(["subscribed", "resync", "subscribed"]);
    expect(fetched).toEqual([BASE, BASE + 10 * 60_000]);
    expect(got.at(-1)).toEqual({ type: "subscribed", sub: "d1", seq: UNSEQUENCED_HUB_BAR, current: { ...seed, v: 20 } });
    push("delta", BASE + 9 * 60_000, [minute(16, 70_300, 3)]);
    expect(got.at(-1)).toEqual({ type: "bar", sub: "d1", seq: UNSEQUENCED_HUB_BAR, bar: { t: KST_DAY / 1000, o: 69_000, h: 70_300, l: 69_000, c: 70_300, v: 23 } });
  });

  test("월봉은 달이 바뀌면 확정하고 새 달 봉을 연다", async () => {
    const lastDay = Date.UTC(2026, 10, 30, 0, 0, 0);
    const monthSeed: Bar = { t: (Date.UTC(2026, 10, 1) - 9 * 3_600_000) / 1000, o: 60_000, h: 72_000, l: 59_000, c: 70_000, v: 500 };
    const monthly = (() => {
      const { feed, subs } = fakeFeed();
      const events: SubEvent[] = [];
      let resolveSeed: (bar: Bar | null) => void = () => {};
      const route = hubBarRoute(feed, () => new Promise<Bar | null>((resolve) => (resolveSeed = resolve)), () => lastDay);
      route.subscribe({ symbol: "005930", venue: "combined", period: "M" }, "m1", (event) => events.push(event));
      const send = (bars: MinuteBar[]) => subs[0]!.handler({ type: "frame", stream: subs[0]!.ref, frame: { kind: "delta", venue: "combined", symbol: 1, sequence: 1, body: { channel: "bars", data: { coveredFromMs: lastDay - 60_000, bars } } } });
      return { events, send, resolve: (bar: Bar | null) => resolveSeed(bar) };
    })();
    monthly.send([{ startMs: lastDay, open: 70_000, high: 70_100, low: 70_000, close: 70_100, volume: 4 }]);
    monthly.resolve(monthSeed);
    await flush();
    monthly.send([{ startMs: lastDay + DAY, open: 71_000, high: 71_000, low: 71_000, close: 71_000, volume: 2 }]);
    expect(monthly.events).toEqual([
      { type: "subscribed", sub: "m1", seq: UNSEQUENCED_HUB_BAR, current: { ...monthSeed, h: 72_000, c: 70_100, v: 504 } },
      { type: "confirmed", sub: "m1", seq: UNSEQUENCED_HUB_BAR, bar: { ...monthSeed, c: 70_100, v: 504 }, incomplete: true },
      { type: "bar", sub: "m1", seq: UNSEQUENCED_HUB_BAR, bar: { t: (Date.UTC(2026, 11, 1) - 9 * 3_600_000) / 1000, o: 71_000, h: 71_000, l: 71_000, c: 71_000, v: 2 } },
    ]);
  });

  test("같은 종목·주기의 칸들은 시드 요청 하나를 함께 쓰고, 멈춘 요청은 10초 뒤 끊고 30초 뒤 다시 받는다", async () => {
    vi.useFakeTimers();
    try {
      const { feed, subs } = fakeFeed();
      const signals: AbortSignal[] = [];
      const route = hubBarRoute(
        feed,
        (_key, signal) => {
          signals.push(signal);
          return new Promise<Bar | null>((_resolve, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
        },
        () => Date.now(),
      );
      const key = { symbol: "005930", venue: "combined", period: "D" } as const;
      const stopA = route.subscribe(key, "a", () => {});
      route.subscribe(key, "b", () => {});
      expect(signals).toHaveLength(0);
      subs[0]!.handler({ type: "frame", stream: subs[0]!.ref, frame: { kind: "snapshot", venue: "combined", symbol: 1, sequence: 1, body: { channel: "bars", data: { coveredFromMs: Date.now(), bars: [] } } } });
      expect(signals).toHaveLength(1);
      stopA();
      expect(signals[0]!.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(signals[0]!.aborted).toBe(true);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(signals).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  test("브라우저 시계가 허브보다 늦어도 시드 기준을 허브의 마지막 분봉에 맞춘다", async () => {
    const seed: Bar = { t: KST_DAY / 1000, o: 69_000, h: 70_000, l: 69_000, c: 70_000, v: 10 };
    const { got, push, settle, fetched } = dayHarness("D", [seed], BASE);
    push("snapshot", BASE, [minute(0, 70_000, 1), minute(5, 70_200, 2)]);
    await settle();
    expect(fetched).toEqual([BASE]);
    expect(got).toEqual([{ type: "subscribed", sub: "d1", seq: UNSEQUENCED_HUB_BAR, current: { t: KST_DAY / 1000, o: 69_000, h: 70_200, l: 69_000, c: 70_200, v: 12 } }]);
    expect(fetched).toHaveLength(1);
  });
});

describe("동일 epoch 캐시 하이드레이션과 서버 스냅샷 분리", () => {
  test("bars는 무손실 숨김·복귀에서 120분 버퍼와 시드를 유지하고 링 유실 스냅샷에서만 resync를 1회 낸다", async () => {
    const BARS: StreamRef = { channel: "bars", venue: "combined", symbol: "005930" };
    const h = createConnectedFeedHarness();
    const seed: Bar = { t: KST_DAY / 1000, o: 69_000, h: 70_000, l: 69_000, c: 70_000, v: 10 };
    let seedFetches = 0;
    const route = hubBarRoute(
      h.feed,
      async () => {
        seedFetches += 1;
        return seed;
      },
      () => BASE + 90 * 60_000,
    );
    const minuteEvents: SubEvent[] = [];
    const dayEvents: SubEvent[] = [];
    route.subscribe({ symbol: "005930", venue: "combined", period: "60m" }, "m60", (event) => minuteEvents.push(event));
    route.subscribe({ symbol: "005930", venue: "combined", period: "D" }, "d1", (event) => dayEvents.push(event));
    await h.flush();
    h.open();
    h.reply({ type: "subscribed", ...BARS, symbolId: 1, epoch: 11 });

    const initial = Array.from({ length: 60 }, (_, i) => minute(i, 70_000 + i, 1));
    h.push({ kind: "snapshot", venue: "combined", symbol: 1, sequence: 1, body: { channel: "bars", data: { coveredFromMs: BASE, bars: initial } } });
    for (let i = 60; i < 90; i++) {
      h.push({ kind: "delta", venue: "combined", symbol: 1, sequence: i - 58, body: { channel: "bars", data: { coveredFromMs: BASE, bars: [minute(i, 70_000 + i, 1)] } } });
    }
    await h.flush();
    expect(seedFetches).toBe(1);
    expect(minuteEvents.filter((event) => event.type === "resync")).toHaveLength(0);
    expect(dayEvents.filter((event) => event.type === "resync")).toHaveLength(0);

    h.hide();
    h.show();
    h.reply({ type: "subscribed", ...BARS, symbolId: 4, epoch: 11 });
    await h.flush();
    expect(seedFetches).toBe(1);
    expect(minuteEvents.filter((event) => event.type === "resync")).toHaveLength(0);
    expect(dayEvents.filter((event) => event.type === "resync")).toHaveLength(0);

    h.push({ kind: "delta", venue: "combined", symbol: 4, sequence: 32, body: { channel: "bars", data: { coveredFromMs: BASE, bars: [minute(120, 70_120, 1)] } } });
    const confirmed = minuteEvents.filter((event): event is Extract<SubEvent, { type: "confirmed" }> => event.type === "confirmed").at(-1);
    expect(confirmed?.bar.t).toBe(at(60));
    expect(confirmed?.bar.v).toBe(30);

    h.close(1006, "");
    h.advance(RECONNECT_DELAYS_MS[0]);
    await h.flush();
    h.open();
    h.reply({ type: "subscribed", ...BARS, symbolId: 7, epoch: 11 });
    h.push({ kind: "snapshot", venue: "combined", symbol: 7, sequence: 40, body: { channel: "bars", data: { coveredFromMs: BASE, bars: [minute(120, 70_120, 1)] } } });
    await h.flush();
    expect(seedFetches).toBe(2);
    expect(minuteEvents.filter((event) => event.type === "resync")).toHaveLength(1);
    expect(dayEvents.filter((event) => event.type === "resync")).toHaveLength(1);
  });

  test("trades와 program은 무손실 숨김·복귀에서 허위 resync를 내지 않고 링 유실 재연결에서도 resync를 1회만 낸다", async () => {
    const TRADE_REF: StreamRef = { channel: "trades", venue: "combined", symbol: "005930" };
    const PROGRAM_REF: StreamRef = { channel: "program", venue: "combined", symbol: "005930" };
    const h = createConnectedFeedHarness();
    const route = hubFeedRoute(h.feed);
    const tradeEvents: FeedEvent[] = [];
    const programEvents: FeedEvent[] = [];
    route.subscribe({ symbol: "005930", kind: "trades", venue: "combined" }, "t1", (event) => tradeEvents.push(event));
    route.subscribe({ symbol: "005930", kind: "program" }, "p1", (event) => programEvents.push(event));
    await h.flush();
    h.open();
    h.reply({ type: "subscribed", ...TRADE_REF, symbolId: 1, epoch: 11 });
    h.reply({ type: "subscribed", ...PROGRAM_REF, symbolId: 2, epoch: 11 });

    const programRow = (sec: number) => ({
      atMs: sec * 1_000,
      price: 70_000,
      sellQty: 1,
      sellAmountMw: 1,
      buyQty: 2,
      buyAmountMw: 2,
      netQty: 1,
      netQtyChange: 1,
      netAmountMw: 1,
      netAmountChangeMw: 1,
    });
    h.push({ kind: "snapshot", venue: "combined", symbol: 1, sequence: 1, body: { channel: "trades", data: [print(70_000, "buy")] } });
    h.push({ kind: "delta", venue: "combined", symbol: 1, sequence: 2, body: { channel: "trades", data: [print(70_100, "buy")] } });
    h.push({ kind: "snapshot", venue: "combined", symbol: 2, sequence: 1, body: { channel: "program", data: [programRow(10)] } });
    h.push({ kind: "delta", venue: "combined", symbol: 2, sequence: 2, body: { channel: "program", data: [programRow(11)] } });

    h.hide();
    h.show();
    h.reply({ type: "subscribed", ...TRADE_REF, symbolId: 3, epoch: 11 });
    h.reply({ type: "subscribed", ...PROGRAM_REF, symbolId: 4, epoch: 11 });
    h.push({ kind: "delta", venue: "combined", symbol: 3, sequence: 3, body: { channel: "trades", data: [print(70_200, "buy")] } });
    h.push({ kind: "delta", venue: "combined", symbol: 4, sequence: 3, body: { channel: "program", data: [programRow(12)] } });
    expect(tradeEvents.filter((event) => event.type === "resync")).toHaveLength(0);
    expect(programEvents.filter((event) => event.type === "resync")).toHaveLength(0);

    h.close(1006, "");
    h.advance(RECONNECT_DELAYS_MS[0]);
    await h.flush();
    h.open();
    h.reply({ type: "subscribed", ...TRADE_REF, symbolId: 5, epoch: 11 });
    h.reply({ type: "subscribed", ...PROGRAM_REF, symbolId: 6, epoch: 11 });
    h.push({ kind: "snapshot", venue: "combined", symbol: 5, sequence: 9, body: { channel: "trades", data: [print(70_900, "buy")] } });
    h.push({ kind: "snapshot", venue: "combined", symbol: 6, sequence: 9, body: { channel: "program", data: [programRow(19)] } });
    expect(tradeEvents.filter((event) => event.type === "resync")).toHaveLength(1);
    expect(programEvents.filter((event) => event.type === "resync")).toHaveLength(1);
  });

  test("brokers는 끊김 뒤 동일 epoch 재연결 캐시에서 gapPending을 지우지 않고 새 스냅샷에 끊김 표시를 남긴다", async () => {
    const BROKERS: StreamRef = { channel: "brokers", venue: "combined", symbol: "005930" };
    const h = createConnectedFeedHarness();
    const route = hubFeedRoute(h.feed);
    let brokerState: BrokerState = EMPTY_BROKER_STATE;
    route.subscribe({ symbol: "005930", kind: "brokers" }, "b1", (event) => {
      if (event.type === "feed_brokers") brokerState = reduceBrokers(brokerState, { type: "snapshot", brokers: event.brokers });
      else if (event.type === "feed_link") brokerState = reduceBrokers(brokerState, { type: "link", live: event.live });
      else if (event.type === "resync") brokerState = reduceBrokers(brokerState, { type: "resync" });
    });
    await h.flush();
    h.open();
    h.reply({ type: "subscribed", ...BROKERS, symbolId: 8, epoch: 11 });
    const firstBody = {
      channel: "brokers" as const,
      data: { atMs: 1_000_000, sells: [], buys: [{ code: "001", name: "키움", cumulativeQty: 50, changeQty: 50 }], foreignNet: 10, foreignChange: 10 },
    };
    h.push({ kind: "snapshot", venue: "combined", symbol: 8, sequence: 1, body: firstBody });
    expect(brokerState.grid.times).toEqual([1_000]);

    h.close(1006, "");
    expect(brokerState.gapPending).toBe(true);

    h.advance(RECONNECT_DELAYS_MS[0]);
    await h.flush();
    h.open();
    h.reply({ type: "subscribed", ...BROKERS, symbolId: 9, epoch: 11 });
    expect(brokerState.gapPending).toBe(true);

    const lateTab = h.addTab();
    const lateEvents: FeedEvent[] = [];
    hubFeedRoute(lateTab.feed).subscribe({ symbol: "005930", kind: "brokers" }, "b2", (event) => lateEvents.push(event));
    expect(lateEvents.some((event) => event.type === "feed_brokers")).toBe(true);

    h.push({
      kind: "delta",
      venue: "combined",
      symbol: 9,
      sequence: 2,
      body: {
        channel: "brokers",
        data: { atMs: 1_060_000, sells: [], buys: [{ code: "001", name: "키움", cumulativeQty: 80, changeQty: 30 }], foreignNet: 20, foreignChange: 10 },
      },
    });
    expect(brokerState.grid.times).toEqual([1_000, 1_060]);
    expect(brokerState.grid.gapBefore).toEqual([false, true]);
  });

  test("멀티탭에서 Tab A가 숨겨진 동안 Tab B가 델타를 받으면 bars·trades·program 모두 끊김 없이 델타를 이어 받는다", async () => {
    const TRADE_REF: StreamRef = { channel: "trades", venue: "combined", symbol: "005930" };
    const PROGRAM_REF: StreamRef = { channel: "program", venue: "combined", symbol: "005930" };
    const BARS_REF: StreamRef = { channel: "bars", venue: "combined", symbol: "005930" };
    const h = createConnectedFeedHarness();
    const tabB = h.addTab();

    const tradeEventsA: FeedEvent[] = [];
    const programEventsA: FeedEvent[] = [];
    const barEventsA: SubEvent[] = [];
    hubFeedRoute(h.feed).subscribe({ symbol: "005930", kind: "trades", venue: "combined" }, "tA", (event) => tradeEventsA.push(event));
    hubFeedRoute(h.feed).subscribe({ symbol: "005930", kind: "program" }, "pA", (event) => programEventsA.push(event));
    hubBarRoute(h.feed).subscribe({ symbol: "005930", venue: "combined", period: "60m" }, "bA", (event) => barEventsA.push(event));

    hubFeedRoute(tabB.feed).subscribe({ symbol: "005930", kind: "trades", venue: "combined" }, "tB", () => {});
    hubFeedRoute(tabB.feed).subscribe({ symbol: "005930", kind: "program" }, "pB", () => {});
    hubBarRoute(tabB.feed).subscribe({ symbol: "005930", venue: "combined", period: "60m" }, "bB", () => {});

    await h.flush();
    h.open();
    h.reply({ type: "subscribed", ...TRADE_REF, symbolId: 1, epoch: 11 });
    h.reply({ type: "subscribed", ...PROGRAM_REF, symbolId: 2, epoch: 11 });
    h.reply({ type: "subscribed", ...BARS_REF, symbolId: 3, epoch: 11 });

    const programRow = (sec: number) => ({
      atMs: sec * 1_000,
      price: 70_000,
      sellQty: 1,
      sellAmountMw: 1,
      buyQty: 2,
      buyAmountMw: 2,
      netQty: 1,
      netQtyChange: 1,
      netAmountMw: 1,
      netAmountChangeMw: 1,
    });
    h.push({ kind: "snapshot", venue: "combined", symbol: 1, sequence: 1, body: { channel: "trades", data: [print(70_000, "buy")] } });
    h.push({ kind: "snapshot", venue: "combined", symbol: 2, sequence: 1, body: { channel: "program", data: [programRow(10)] } });
    h.push({ kind: "snapshot", venue: "combined", symbol: 3, sequence: 1, body: { channel: "bars", data: { coveredFromMs: BASE, bars: [minute(0, 70_000, 1)] } } });

    h.hide();
    h.push({ kind: "delta", venue: "combined", symbol: 1, sequence: 2, body: { channel: "trades", data: [print(70_100, "buy")] } });
    h.push({ kind: "delta", venue: "combined", symbol: 2, sequence: 2, body: { channel: "program", data: [programRow(11)] } });
    for (let i = 1; i <= 70; i++) {
      h.push({ kind: "delta", venue: "combined", symbol: 3, sequence: 1 + i, body: { channel: "bars", data: { coveredFromMs: BASE, bars: [minute(i, 70_000 + i, 1)] } } });
    }

    h.show();
    expect(tradeEventsA.filter((event) => event.type === "resync")).toHaveLength(0);
    expect(programEventsA.filter((event) => event.type === "resync")).toHaveLength(0);
    expect(tradeEventsA.filter((event) => event.type === "feed_trades").flatMap((event) => event.trades.map((t) => t.price))).toEqual([70_100]);
    expect(programEventsA.filter((event) => event.type === "feed_program").map((event) => event.row.t)).toEqual([11]);
    expect(barEventsA.filter((event) => event.type === "resync")).toHaveLength(0);
    expect(barEventsA.filter((event) => event.type === "confirmed")).toHaveLength(1);
  });

  test("recoverAppendSnapshot은 빈 초기·접미 접두 겹침·내부 포함은 누락분만 돌려주고 겹침이 없거나 용량 이상이면 gap을 낸다", () => {
    const eq = (a: number, b: number) => a === b;
    expect(recoverAppendSnapshot([], [], eq, 5)).toEqual({ kind: "recovered", missing: [] });
    expect(recoverAppendSnapshot([], [1, 2, 3], eq, 5)).toEqual({ kind: "recovered", missing: [1, 2, 3] });
    expect(recoverAppendSnapshot([], [1, 2, 3, 4, 5], eq, 5)).toEqual({ kind: "gap" });
    expect(recoverAppendSnapshot([1, 2], [], eq, 5)).toEqual({ kind: "gap" });
    expect(recoverAppendSnapshot([1, 2, 3], [1, 2, 3], eq, 5)).toEqual({ kind: "recovered", missing: [] });
    expect(recoverAppendSnapshot([1, 2, 3], [2, 3, 4, 5], eq, 5)).toEqual({ kind: "recovered", missing: [4, 5] });
    expect(recoverAppendSnapshot([2, 3], [1, 2, 3, 4, 5], eq, 5)).toEqual({ kind: "recovered", missing: [4, 5] });
    expect(recoverAppendSnapshot([1, 2, 3], [4, 5, 6], eq, 5)).toEqual({ kind: "gap" });
  });

  test("호가 채널은 동일 epoch 탭 복귀·재연결의 cache 재전달을 걸러 잔량 증감 초기화를 막고 신규 탭에는 전달한다", async () => {
    const BOOK_REF: StreamRef = { channel: "book", venue: "combined", symbol: "005930" };
    const h = createConnectedFeedHarness();
    const events: FeedEvent[] = [];
    hubFeedRoute(h.feed).subscribe({ symbol: "005930", kind: "book", venue: "combined" }, "bk1", (event) => events.push(event));

    await h.flush();
    h.open();
    h.reply({ type: "subscribed", ...BOOK_REF, symbolId: 7, epoch: 11 });
    h.push({
      kind: "snapshot",
      venue: "combined",
      symbol: 7,
      sequence: 1,
      body: {
        channel: "book",
        data: { atMs: 1_000_000, asks: [{ price: 70_100, quantity: 100 }], bids: [{ price: 70_000, quantity: 200 }], totalAskQuantity: 100, totalBidQuantity: 200, expected: null },
      },
    });
    h.push({
      kind: "delta",
      venue: "combined",
      symbol: 7,
      sequence: 2,
      body: {
        channel: "book",
        data: { atMs: 1_001_000, asks: [{ price: 70_100, quantity: 130 }], bids: [{ price: 70_000, quantity: 200 }], totalAskQuantity: 130, totalBidQuantity: 200, expected: null },
      },
    });
    expect(events.filter((event) => event.type === "feed_book")).toHaveLength(2);

    h.hide();
    h.show();
    h.reply({ type: "subscribed", ...BOOK_REF, symbolId: 8, epoch: 11 });
    expect(events.filter((event) => event.type === "feed_book")).toHaveLength(2);

    const lateTab = h.addTab();
    const lateEvents: FeedEvent[] = [];
    hubFeedRoute(lateTab.feed).subscribe({ symbol: "005930", kind: "book", venue: "combined" }, "bk2", (event) => lateEvents.push(event));
    expect(lateEvents.filter((event) => event.type === "feed_book")).toHaveLength(1);
  });
});

describe("허브 분봉 증분 접기 성능·정확성", () => {
  test("180개 분봉 델타를 받을 때 정렬 0회·O(1) 증분 접기로 누적 OHLCV를 계산하고, 과거 분봉 역순 보정도 반영한다", async () => {
    let highReads = 0;
    const trackedMinute = (n: number, high = 70_100 + n): MinuteBar =>
      new Proxy(
        { startMs: BASE + n * 60_000, open: 70_000 + n, high, low: 69_900 + n, close: 70_050 + n, volume: 10 },
        {
          get(target, prop) {
            if (prop === "high") highReads += 1;
            return Reflect.get(target, prop);
          },
        },
      );
    const { feed, subs } = fakeFeed();
    const got: SubEvent[] = [];
    const seed: Bar = { t: KST_DAY / 1000, o: 69_000, h: 70_500, l: 68_800, c: 70_000, v: 1_000 };
    const route = hubBarRoute(feed, async () => seed, () => BASE);
    const stop = route.subscribe({ symbol: "005930", venue: "combined", period: "D" }, "d-inc", (event) => got.push(event));
    const push = (kind: "snapshot" | "delta", bars: MinuteBar[]) =>
      subs[0]!.handler({ type: "frame", stream: subs[0]!.ref, frame: { kind, venue: "combined", symbol: 1, sequence: 1, body: { channel: "bars", data: { coveredFromMs: BASE, bars } } } });

    push("snapshot", Array.from({ length: 60 }, (_, i) => trackedMinute(i)));
    await flush();

    highReads = 0;
    const sortSpy = vi.spyOn(Array.prototype, "sort");
    for (let i = 60; i < 240; i++) {
      push("delta", [trackedMinute(i)]);
    }
    expect(sortSpy).not.toHaveBeenCalled();
    expect(highReads).toBe(360);
    sortSpy.mockRestore();

    const latest = got.at(-1);
    expect(latest).toEqual({
      type: "bar",
      sub: "d-inc",
      seq: UNSEQUENCED_HUB_BAR,
      bar: { t: KST_DAY / 1000, o: 69_000, h: 70_500, l: 68_800, c: 70_050 + 239, v: 1_000 + 181 * 10 },
    });

    push("delta", [trackedMinute(200, 80_000)]);
    expect(got.at(-1)).toEqual({
      type: "bar",
      sub: "d-inc",
      seq: UNSEQUENCED_HUB_BAR,
      bar: { t: KST_DAY / 1000, o: 69_000, h: 80_000, l: 68_800, c: 70_050 + 239, v: 1_000 + 181 * 10 },
    });

    const evictSortSpy = vi.spyOn(Array.prototype, "sort");
    for (let i = 240; i < 560; i++) {
      push("delta", [trackedMinute(i)]);
    }
    expect(evictSortSpy).not.toHaveBeenCalled();
    evictSortSpy.mockRestore();
    expect(got.at(-1)).toEqual({
      type: "bar",
      sub: "d-inc",
      seq: UNSEQUENCED_HUB_BAR,
      bar: { t: KST_DAY / 1000, o: 69_000, h: 80_000, l: 68_800, c: 70_050 + 559, v: 1_000 + 501 * 10 },
    });
    stop();
  });
});

describe("허브 봉 빈 구독 확인", () => {
  test("분봉과 일봉 모두 봉 프레임이 없어도 허브 subscribed를 받으면 즉시 current: null subscribed를 낸다", () => {
    for (const period of ["1m", "D"] as const) {
      const { feed, subs } = fakeFeed();
      const got: SubEvent[] = [];
      let seedCalls = 0;
      const route = hubBarRoute(
        feed,
        async () => {
          seedCalls += 1;
          return null;
        },
        () => BASE,
      );
      route.subscribe({ symbol: "005930", venue: "combined", period }, "s1", (event) => got.push(event));
      subs[0]!.handler({ type: "subscribed", stream: subs[0]!.ref });
      expect(got).toEqual([{ type: "subscribed", sub: "s1", seq: UNSEQUENCED_HUB_BAR, current: null }]);
      expect(seedCalls).toBe(0);
    }
  });

  test("이미 구독 확인된 빈 SharedMinutes에 합류하는 두 번째 차트도 즉시 subscribed를 받는다", () => {
    const { feed, subs } = fakeFeed();
    const first: SubEvent[] = [];
    const secondMinute: SubEvent[] = [];
    const secondDay: SubEvent[] = [];
    const route = hubBarRoute(feed, async () => null, () => BASE);
    route.subscribe({ symbol: "005930", venue: "combined", period: "1m" }, "s1", (event) => first.push(event));
    subs[0]!.handler({ type: "subscribed", stream: subs[0]!.ref });
    route.subscribe({ symbol: "005930", venue: "combined", period: "5m" }, "s2", (event) => secondMinute.push(event));
    route.subscribe({ symbol: "005930", venue: "combined", period: "D" }, "s3", (event) => secondDay.push(event));
    expect(subs).toHaveLength(1);
    expect(secondMinute).toEqual([{ type: "subscribed", sub: "s2", seq: UNSEQUENCED_HUB_BAR, current: null }]);
    expect(secondDay).toEqual([{ type: "subscribed", sub: "s3", seq: UNSEQUENCED_HUB_BAR, current: null }]);
  });

  test("프레임 없이 subscribed를 받은 뒤 첫 봉 스냅샷이 도착하면 중복 subscribed나 resync 없이 bar만 전달한다", async () => {
    const minuteRig = barHarness("1m");
    minuteRig.subs[0]!.handler({ type: "subscribed", stream: minuteRig.subs[0]!.ref });
    minuteRig.push("snapshot", BASE, [minute(0, 70_000, 3)]);
    expect(minuteRig.got).toEqual([
      { type: "subscribed", sub: "s9", seq: UNSEQUENCED_HUB_BAR, current: null },
      { type: "bar", sub: "s9", seq: UNSEQUENCED_HUB_BAR, bar: { t: at(0), o: 70_000, h: 70_000, l: 70_000, c: 70_000, v: 3 } },
    ]);

    const seed: Bar = { t: KST_DAY / 1000, o: 69_000, h: 70_500, l: 68_800, c: 70_000, v: 1_000 };
    const { feed, subs } = fakeFeed();
    const dayGot: SubEvent[] = [];
    const dayRoute = hubBarRoute(feed, async () => seed, () => BASE);
    dayRoute.subscribe({ symbol: "005930", venue: "combined", period: "D" }, "d1", (event) => dayGot.push(event));
    subs[0]!.handler({ type: "subscribed", stream: subs[0]!.ref });
    subs[0]!.handler({ type: "frame", stream: subs[0]!.ref, frame: { kind: "snapshot", venue: "combined", symbol: 1, sequence: 1, body: { channel: "bars", data: { coveredFromMs: BASE, bars: [minute(0, 70_100, 5)] } } } });
    await flush();
    expect(dayGot).toEqual([
      { type: "subscribed", sub: "d1", seq: UNSEQUENCED_HUB_BAR, current: null },
      { type: "bar", sub: "d1", seq: UNSEQUENCED_HUB_BAR, bar: { t: KST_DAY / 1000, o: 69_000, h: 70_500, l: 68_800, c: 70_100, v: 1_005 } },
    ]);
  });

  test("rejected로 sub_error를 낸 뒤 다시 subscribed가 오면 current: null subscribed를 다시 전달한다", async () => {
    for (const period of ["1m", "D"] as const) {
      const seed: Bar = { t: KST_DAY / 1000, o: 69_000, h: 70_500, l: 68_800, c: 70_000, v: 1_000 };
      const { feed, subs } = fakeFeed();
      const got: SubEvent[] = [];
      const route = hubBarRoute(feed, async () => seed, () => BASE);
      route.subscribe({ symbol: "005930", venue: "combined", period }, "r1", (event) => got.push(event));
      const sub = subs[0]!;
      sub.handler({ type: "rejected", stream: sub.ref, reason: "subscription_limit" });
      sub.handler({ type: "subscribed", stream: sub.ref });
      sub.handler({ type: "frame", stream: sub.ref, frame: { kind: "snapshot", venue: "combined", symbol: 1, sequence: 1, body: { channel: "bars", data: { coveredFromMs: BASE, bars: [minute(0, 70_100, 5)] } } } });
      await flush();
      sub.handler({ type: "rejected", stream: sub.ref, reason: "subscription_limit" });
      sub.handler({ type: "subscribed", stream: sub.ref });
      expect(got.map((event) => event.type)).toEqual(["sub_error", "subscribed", "bar", "sub_error", "subscribed"]);
      expect(got[1]).toEqual({ type: "subscribed", sub: "r1", seq: UNSEQUENCED_HUB_BAR, current: null });
      expect(got[4]).toEqual({ type: "subscribed", sub: "r1", seq: UNSEQUENCED_HUB_BAR, current: null });
    }
  });
});

describe("정규장 허브·직결 실시간 봉 필터링", () => {
  const kstMs = (hh: number, mm: number, ss = 0) => Date.parse(`2026-12-01T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}+09:00`);
  const barAt = (hh: number, mm: number, price: number, volume = 10): MinuteBar => ({
    startMs: kstMs(hh, mm),
    open: price,
    high: price,
    low: price,
    close: price,
    volume,
  });

  test.each([
    ["combined", "1m"],
    ["combined", "60m"],
    ["combined", "D"],
    ["krx", "1m"],
    ["krx", "60m"],
    ["krx", "D"],
  ] as const)("%s %s 정규장 구독은 15:30만 반영하고 08:30·15:35·18:00 델타는 무시한다", async (venue, period) => {
    const seedBar: Bar = { t: kstMs(0, 0) / 1000, o: 70_000, h: 70_000, l: 70_000, c: 70_000, v: 1_000 };
    const engine = new EngineFeed({ now: () => kstMs(8, 30) });
    engine.setSeats(new Set(["005930"]), true);
    const emptyPast = async () => ({ symbol: "005930", venue, period, bars: [], current: null, nextBefore: null, seq: null });
    const route = hubBarRoute(engine, async () => seedBar, () => kstMs(9, 0), emptyPast);
    const got: SubEvent[] = [];
    const stop = route.subscribe({ symbol: "005930", venue, period, regularHours: true }, "s1", (event) => got.push(event));
    await flush();

    const sendTrade = (hh: number, mm: number, ss: number, price: number) => {
      engine.receiveMarket([{ type: "trades", symbol: "005930", venue, prints: [{ atMs: kstMs(hh, mm, ss), price, quantity: 5, side: "buy", venue: venue === "krx" ? "krx" : "nxt" }] }]);
    };

    sendTrade(8, 30, 0, 60_000);
    await flush();
    const barsAfterPre = got.filter((e) => e.type === "bar");
    if (period === "D") {
      expect(barsAfterPre.some((e) => e.bar.c === 70_000)).toBe(true);
    }
    expect(barsAfterPre.some((e) => e.bar.c === 60_000)).toBe(false);

    sendTrade(15, 30, 45, 71_000);
    await flush();
    const allPricesAfterClose = got.flatMap((e) => (e.type === "bar" ? [e.bar.c] : e.type === "subscribed" && e.current ? [e.current.c] : []));
    expect(allPricesAfterClose).toContain(71_000);

    const countBeforeAfterHours = got.length;
    sendTrade(15, 35, 0, 80_000);
    sendTrade(18, 0, 0, 90_000);
    await flush();
    expect(got.length).toBe(countBeforeAfterHours);
    stop();
  });

  test("nxt는 regularHours: true여도 18:00 봉을 그대로 반영한다", () => {
    const { feed, subs } = fakeFeed();
    const got: SubEvent[] = [];
    const route = hubBarRoute(feed, async () => null, () => kstMs(18, 0));
    const stop = route.subscribe({ symbol: "005930", venue: "nxt", period: "1m", regularHours: true }, "n1", (event) => got.push(event));
    const push = (kind: "snapshot" | "delta", bars: MinuteBar[]) => {
      subs[0]!.handler({ type: "frame", stream: subs[0]!.ref, frame: { kind, venue: "nxt", symbol: 1, sequence: 1, body: { channel: "bars", data: { coveredFromMs: kstMs(8, 0), bars } } } });
    };
    push("snapshot", [barAt(15, 30, 71_000)]);
    push("delta", [barAt(18, 0, 75_000)]);
    expect(got.some((e) => e.type === "bar" && e.bar.c === 75_000)).toBe(true);
    stop();
  });

  test("같은 종목·거래소의 전체 뷰와 정규장 뷰는 상위 구독 하나를 공유하고 서로 격리된다", () => {
    const { feed, subs } = fakeFeed();
    const fullGot: SubEvent[] = [];
    const regularGot: SubEvent[] = [];
    const route = hubBarRoute(feed, async () => null, () => kstMs(15, 30));
    const stopFull = route.subscribe({ symbol: "005930", venue: "combined", period: "1m" }, "f1", (event) => fullGot.push(event));
    const push = (kind: "snapshot" | "delta", bars: MinuteBar[]) => {
      subs[0]!.handler({ type: "frame", stream: subs[0]!.ref, frame: { kind, venue: "combined", symbol: 1, sequence: 1, body: { channel: "bars", data: { coveredFromMs: kstMs(8, 0), bars } } } });
    };
    push("snapshot", [barAt(8, 30, 60_000), barAt(15, 30, 71_000)]);
    const stopRegular = route.subscribe({ symbol: "005930", venue: "combined", period: "1m", regularHours: true }, "r1", (event) => regularGot.push(event));
    expect(subs).toHaveLength(1);
    expect(regularGot).toEqual([{ type: "subscribed", sub: "r1", seq: UNSEQUENCED_HUB_BAR, current: { t: kstMs(15, 30) / 1000, o: 71_000, h: 71_000, l: 71_000, c: 71_000, v: 10 } }]);
    const regularCountBefore = regularGot.length;
    push("delta", [barAt(18, 0, 88_000)]);
    expect(fullGot.some((e) => e.type === "bar" && e.bar.c === 88_000)).toBe(true);
    expect(regularGot.length).toBe(regularCountBefore);
    stopRegular();
    expect(subs[0]!.live).toBe(true);
    stopFull();
    expect(subs[0]!.live).toBe(false);
  });

  test("sharedSeeds는 정규장과 전체 일봉 시드 요청을 별도로 격리한다", async () => {
    const { feed, subs } = fakeFeed();
    const seenKeys: SeriesKey[] = [];
    const route = hubBarRoute(
      feed,
      async (key) => {
        seenKeys.push(key);
        return { t: kstMs(0, 0) / 1000, o: 70_000, h: 70_000, l: 70_000, c: key.regularHours ? 71_000 : 72_000, v: 1_000 };
      },
      () => kstMs(18, 0),
    );
    const fullGot: SubEvent[] = [];
    const regularGot: SubEvent[] = [];
    const stopFull = route.subscribe({ symbol: "005930", venue: "combined", period: "D" }, "df", (event) => fullGot.push(event));
    const stopRegular = route.subscribe({ symbol: "005930", venue: "combined", period: "D", regularHours: true }, "dr", (event) => regularGot.push(event));
    subs[0]!.handler({ type: "frame", stream: subs[0]!.ref, frame: { kind: "snapshot", venue: "combined", symbol: 1, sequence: 1, body: { channel: "bars", data: { coveredFromMs: kstMs(18, 0), bars: [] } } } });
    await flush();
    expect(seenKeys.map((k) => Boolean(k.regularHours))).toEqual([false, true]);
    expect(fullGot.find((e) => e.type === "subscribed")?.current?.c).toBe(72_000);
    expect(regularGot.find((e) => e.type === "subscribed")?.current?.c).toBe(71_000);
    stopFull();
    stopRegular();
  });

  test("개장 지연일 정규장 구독은 09:30을 제외하고 10:00~16:30을 통과시키며 16:31을 무시한다", () => {
    const csatMs = (hh: number, mm: number) => Date.parse(`2026-11-19T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00+09:00`);
    const csatBar = (hh: number, mm: number, price: number): MinuteBar => ({
      startMs: csatMs(hh, mm),
      open: price,
      high: price,
      low: price,
      close: price,
      volume: 10,
    });
    useServerCalendarStore.setState({
      closedDays: [],
      openOverrides: [],
      tradingHours: { "20261119": { openMinute: 600, closeMinute: 990 } },
    });
    const { feed, subs } = fakeFeed();
    const got: SubEvent[] = [];
    const route = hubBarRoute(feed, async () => null, () => csatMs(16, 30));
    const stop = route.subscribe({ symbol: "005930", venue: "combined", period: "1m", regularHours: true }, "csat-1", (event) => got.push(event));
    try {
      const push = (kind: "snapshot" | "delta", bars: MinuteBar[]) => {
        subs[0]!.handler({
          type: "frame",
          stream: subs[0]!.ref,
          frame: { kind, venue: "combined", symbol: 1, sequence: 1, body: { channel: "bars", data: { coveredFromMs: csatMs(8, 0), bars } } },
        });
      };
      push("snapshot", [csatBar(9, 30, 60_000)]);
      expect(got.some((e) => (e.type === "bar" && e.bar.c === 60_000) || (e.type === "subscribed" && e.current?.c === 60_000))).toBe(false);

      push("delta", [csatBar(10, 0, 70_000)]);
      expect(got.some((e) => (e.type === "bar" && e.bar.c === 70_000) || (e.type === "subscribed" && e.current?.c === 70_000))).toBe(true);

      push("delta", [csatBar(16, 30, 72_000)]);
      expect(got.some((e) => e.type === "bar" && e.bar.c === 72_000)).toBe(true);

      const countBeforeAfter = got.length;
      push("delta", [csatBar(16, 31, 80_000)]);
      expect(got.length).toBe(countBeforeAfter);
    } finally {
      stop();
      useServerCalendarStore.setState({ closedDays: [], openOverrides: [], tradingHours: {} });
    }
  });

  test("구독 도중 tradingHours가 도착하면 regularStore를 fullStore에서 다시 구성하고 정규장 뷰에 반영한다", () => {
    const csatMs = (hh: number, mm: number) => Date.parse(`2026-11-19T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00+09:00`);
    const csatBar = (hh: number, mm: number, price: number): MinuteBar => ({
      startMs: csatMs(hh, mm),
      open: price,
      high: price,
      low: price,
      close: price,
      volume: 10,
    });
    useServerCalendarStore.setState({ closedDays: [], openOverrides: [], tradingHours: {} });
    const { feed, subs } = fakeFeed();
    const got: SubEvent[] = [];
    const route = hubBarRoute(feed, async () => null, () => csatMs(16, 30));
    const stop = route.subscribe({ symbol: "005930", venue: "combined", period: "1m", regularHours: true }, "csat-late", (event) => got.push(event));
    try {
      subs[0]!.handler({
        type: "frame",
        stream: subs[0]!.ref,
        frame: {
          kind: "snapshot",
          venue: "combined",
          symbol: 1,
          sequence: 1,
          body: {
            channel: "bars",
            data: {
              coveredFromMs: csatMs(8, 0),
              bars: [csatBar(9, 30, 60_000), csatBar(16, 29, 72_000)],
            },
          },
        },
      });
      expect(got).toEqual([
        { type: "subscribed", sub: "csat-late", seq: UNSEQUENCED_HUB_BAR, current: { t: csatMs(9, 30) / 1000, o: 60_000, h: 60_000, l: 60_000, c: 60_000, v: 10 } },
      ]);

      useServerCalendarStore.setState({
        closedDays: [],
        openOverrides: [],
        tradingHours: { "20261119": { openMinute: 600, closeMinute: 990 } },
      });
      expect(got.slice(1)).toEqual([
        { type: "resync" },
        { type: "subscribed", sub: "csat-late", seq: UNSEQUENCED_HUB_BAR, current: { t: csatMs(16, 29) / 1000, o: 72_000, h: 72_000, l: 72_000, c: 72_000, v: 10 } },
      ]);
    } finally {
      stop();
      useServerCalendarStore.setState({ closedDays: [], openOverrides: [], tradingHours: {} });
    }
  });
});

describe("120분·240분 KST 정렬과 장기 버퍼 누적", () => {
  const kstMs = (hh: number, mm: number) =>
    Date.parse(`2026-12-01T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00+09:00`);

  test("KST 09:00·11:30·13:00·16:00·18:30 체결이 서버와 같은 120분·240분 구간에 들어간다", () => {
    expect(bucketOf(kstMs(9, 0), 120)).toBe(kstMs(8, 0));
    expect(bucketOf(kstMs(11, 30), 120)).toBe(kstMs(10, 0));
    expect(bucketOf(kstMs(13, 0), 120)).toBe(kstMs(12, 0));
    expect(bucketOf(kstMs(16, 0), 120)).toBe(kstMs(16, 0));
    expect(bucketOf(kstMs(18, 30), 120)).toBe(kstMs(18, 0));

    expect(bucketOf(kstMs(9, 0), 240)).toBe(kstMs(8, 0));
    expect(bucketOf(kstMs(11, 30), 240)).toBe(kstMs(8, 0));
    expect(bucketOf(kstMs(13, 0), 240)).toBe(kstMs(12, 0));
    expect(bucketOf(kstMs(16, 0), 240)).toBe(kstMs(16, 0));
    expect(bucketOf(kstMs(18, 30), 240)).toBe(kstMs(16, 0));

    const { feed, subs } = fakeFeed();
    const got120: SubEvent[] = [];
    const got240: SubEvent[] = [];
    const route = hubBarRoute(feed);
    const stop120 = route.subscribe({ symbol: "005930", venue: "combined", period: "120m" }, "m120", (e) => got120.push(e));
    const stop240 = route.subscribe({ symbol: "005930", venue: "combined", period: "240m" }, "m240", (e) => got240.push(e));
    const push = (kind: "snapshot" | "delta", hh: number, mm: number, price: number) =>
      subs[0]!.handler({
        type: "frame",
        stream: subs[0]!.ref,
        frame: {
          kind,
          venue: "combined",
          symbol: 1,
          sequence: 1,
          body: {
            channel: "bars",
            data: {
              coveredFromMs: kstMs(8, 0),
              bars: [{ startMs: kstMs(hh, mm), open: price, high: price, low: price, close: price, volume: 1 }],
            },
          },
        },
      });
    push("snapshot", 9, 0, 70_000);
    push("delta", 11, 30, 71_000);
    push("delta", 13, 0, 72_000);
    push("delta", 16, 0, 73_000);
    push("delta", 18, 30, 74_000);

    const emittedStarts = (events: readonly SubEvent[]) =>
      events.flatMap((e) => (e.type === "subscribed" && e.current ? [e.current.t] : e.type === "bar" ? [e.bar.t] : []));
    expect(emittedStarts(got120)).toEqual([kstMs(8, 0), kstMs(10, 0), kstMs(12, 0), kstMs(16, 0), kstMs(18, 0)].map((ms) => ms / 1000));
    expect(emittedStarts(got240)).toEqual([kstMs(8, 0), kstMs(8, 0), kstMs(12, 0), kstMs(16, 0), kstMs(16, 0)].map((ms) => ms / 1000));
    stop120();
    stop240();
  });

  test("240분 봉 전체(KST 08:00~11:59) 240개 연속 1분봉 누적 후 12:00에 초반 시가·고가·저가·거래량이 온전한 봉을 확정한다", () => {
    const { feed, subs } = fakeFeed();
    const got: SubEvent[] = [];
    const route = hubBarRoute(feed);
    const stop = route.subscribe({ symbol: "005930", venue: "combined", period: "240m" }, "m240", (e) => got.push(e));
    const startMs = kstMs(8, 0);
    const barAt = (i: number): MinuteBar => {
      const open = i === 0 ? 70_000 : 71_000;
      const high = i === 5 ? 79_500 : 71_500;
      const low = i === 10 ? 61_200 : 70_500;
      const close = i === 239 ? 72_300 : 71_000;
      return { startMs: startMs + i * 60_000, open, high: Math.max(open, high, close), low: Math.min(open, low, close), close, volume: 10 };
    };
    subs[0]!.handler({
      type: "frame",
      stream: subs[0]!.ref,
      frame: { kind: "snapshot", venue: "combined", symbol: 1, sequence: 1, body: { channel: "bars", data: { coveredFromMs: startMs, bars: [barAt(0)] } } },
    });
    for (let i = 1; i < 240; i++) {
      subs[0]!.handler({
        type: "frame",
        stream: subs[0]!.ref,
        frame: { kind: "delta", venue: "combined", symbol: 1, sequence: i + 1, body: { channel: "bars", data: { coveredFromMs: startMs, bars: [barAt(i)] } } },
      });
    }
    const beforeClose = got.at(-1);
    expect(beforeClose).toEqual({
      type: "bar",
      sub: "m240",
      seq: UNSEQUENCED_HUB_BAR,
      bar: { t: startMs / 1000, o: 70_000, h: 79_500, l: 61_200, c: 72_300, v: 2_400 },
    });

    subs[0]!.handler({
      type: "frame",
      stream: subs[0]!.ref,
      frame: { kind: "delta", venue: "combined", symbol: 1, sequence: 241, body: { channel: "bars", data: { coveredFromMs: startMs, bars: [{ startMs: kstMs(12, 0), open: 72_400, high: 72_500, low: 72_300, close: 72_450, volume: 5 }] } } },
    });
    const confirmed = got.find((e) => e.type === "confirmed");
    expect(confirmed).toEqual({
      type: "confirmed",
      sub: "m240",
      seq: UNSEQUENCED_HUB_BAR,
      bar: { t: startMs / 1000, o: 70_000, h: 79_500, l: 61_200, c: 72_300, v: 2_400 },
    });
    expect(got.filter((e) => e.type === "resync")).toHaveLength(0);
    stop();
  });

  test("늦게 합류한 240분 탭이 60분 상한 허브 스냅샷을 받으면 미완성 봉 대신 REST 시드로 보완한다", async () => {
    const { feed, subs } = fakeFeed();
    const got: SubEvent[] = [];
    const startMs = kstMs(8, 0);
    let seedRequests = 0;
    const past = async () => {
      seedRequests += 1;
      return {
        symbol: "005930",
        venue: "combined" as const,
        period: "240m" as const,
        bars: [],
        current: { t: startMs / 1000, o: 70_000, h: 79_500, l: 61_200, c: 71_000, v: 1_500 },
        nextBefore: null,
        seq: null,
        asOf: kstMs(10, 30) / 1000,
      };
    };
    const route = hubBarRoute(feed, async () => null, () => kstMs(10, 30), past);
    const stop = route.subscribe({ symbol: "005930", venue: "combined", period: "240m" }, "late240", (e) => got.push(e));

    const cappedBars: MinuteBar[] = Array.from({ length: 60 }, (_, i) => ({
      startMs: kstMs(9, 30) + i * 60_000,
      open: 71_000,
      high: 71_200,
      low: 70_900,
      close: 71_100,
      volume: 10,
    }));
    subs[0]!.handler({
      type: "frame",
      stream: subs[0]!.ref,
      frame: { kind: "snapshot", venue: "combined", symbol: 1, sequence: 1, body: { channel: "bars", data: { coveredFromMs: startMs, bars: cappedBars } } },
    });
    expect(got).toEqual([{ type: "subscribed", sub: "late240", seq: UNSEQUENCED_HUB_BAR, current: null }]);
    expect(seedRequests).toBe(1);
    await flush();
    expect(got.at(-1)).toEqual({
      type: "bar",
      sub: "late240",
      seq: UNSEQUENCED_HUB_BAR,
      bar: { t: startMs / 1000, o: 70_000, h: 79_500, l: 61_200, c: 71_100, v: 1_500 },
    });
    stop();
  });

  test("정규장 전용 240분 탭이 15:15~16:14 60분 상한 스냅샷을 받으면 잘린 12:00 봉 대신 REST 시드로 보완한다", async () => {
    const { feed, subs } = fakeFeed();
    const got: SubEvent[] = [];
    const bucket12 = kstMs(12, 0);
    let seedRequests = 0;
    const past = async () => {
      seedRequests += 1;
      return {
        symbol: "005930",
        venue: "combined" as const,
        period: "240m" as const,
        bars: [],
        current: { t: bucket12 / 1000, o: 70_000, h: 74_000, l: 69_500, c: 72_000, v: 2_000 },
        nextBefore: null,
        seq: null,
        asOf: kstMs(16, 15) / 1000,
      };
    };
    const route = hubBarRoute(feed, async () => null, () => kstMs(16, 15), past);
    const stop = route.subscribe(
      { symbol: "005930", venue: "combined", period: "240m", regularHours: true },
      "late240-reg",
      (e) => got.push(e),
    );

    const cappedBars: MinuteBar[] = Array.from({ length: 60 }, (_, i) => ({
      startMs: kstMs(15, 15) + i * 60_000,
      open: 72_000,
      high: 72_200,
      low: 71_900,
      close: 72_100,
      volume: 10,
    }));
    subs[0]!.handler({
      type: "frame",
      stream: subs[0]!.ref,
      frame: {
        kind: "snapshot",
        venue: "combined",
        symbol: 1,
        sequence: 1,
        body: { channel: "bars", data: { coveredFromMs: kstMs(8, 0), bars: cappedBars } },
      },
    });
    expect(got).toEqual([{ type: "subscribed", sub: "late240-reg", seq: UNSEQUENCED_HUB_BAR, current: null }]);
    expect(seedRequests).toBe(1);
    await flush();
    expect(got.at(-1)).toEqual({
      type: "bar",
      sub: "late240-reg",
      seq: UNSEQUENCED_HUB_BAR,
      bar: { t: bucket12 / 1000, o: 70_000, h: 74_000, l: 69_500, c: 72_100, v: 2_000 },
    });
    stop();
  });
});
