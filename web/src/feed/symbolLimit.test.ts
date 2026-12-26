import { describe, expect, test } from "vitest";
import type { FeedRejectReason } from "../api/generated/contract/FeedRejectReason";
import { createConnectedFeedHarness, type ConnectedFeedHarness } from "./feedTestHarness";
import { ACCOUNT_SYMBOL_QUOTA } from "./hub";
import { type HubEvent, RECONNECT_DELAYS_MS, SOCKET_OPEN_WAIT_MS, type StreamRef, streamId, SYMBOL_LIMIT_WAIT_MS, type TicketHolder } from "./protocol";

const stream = (channel: StreamRef["channel"], symbol: string): StreamRef => ({ channel, venue: "combined", symbol });
const QUOTE_C = stream("quote", "000810");
const TRADES_A = stream("trades", "005930");
const PROGRAM_A = stream("program", "005930");
const BARS_A = stream("bars", "005930");
const BOOK_B = stream("book", "000660");
const WANTS = [QUOTE_C, TRADES_A, PROGRAM_A, BARS_A, BOOK_B];

const sentIds = (harness: ConnectedFeedHarness, type: "subscribe" | "unsubscribe") =>
  harness.sent().flatMap((message) => (message.type === type ? [streamId(message)] : [])).sort();
const ids = (...refs: StreamRef[]) => refs.map(streamId).sort();

const quote = (symbol: string): StreamRef => stream("quote", symbol);
const subscribed = (harness: ConnectedFeedHarness, ...refs: StreamRef[]) =>
  refs.forEach((ref, index) => harness.reply({ type: "subscribed", ...ref, symbolId: index + 1, epoch: 1 }));
const refuse = (harness: ConnectedFeedHarness, reason: FeedRejectReason, ...refs: StreamRef[]) =>
  refs.forEach((ref) => harness.reply({ type: "rejected", ...ref, reason }));
const countSent = (harness: ConnectedFeedHarness, type: "subscribe" | "unsubscribe", ref: StreamRef) =>
  sentIds(harness, type).filter((id) => id === streamId(ref)).length;

async function connect(holder: TicketHolder, wants: readonly StreamRef[] = WANTS) {
  const harness = createConnectedFeedHarness({ holder });
  const events: HubEvent[] = [];
  const limits: number[] = [];
  harness.feed.watchSymbolLimit((symbols) => limits.push(symbols));
  const stops = new Map(wants.map((ref) => [streamId(ref), harness.feed.subscribe(ref, (event) => events.push(event))]));
  await harness.flush();
  const rejected = () => events.flatMap((event) => (event.type === "rejected" ? [streamId(event.stream)] : [])).sort();
  return { harness, events, limits, stops, rejected };
}

describe("방문자 연결의 종목 한도", () => {
  test("허브가 한도를 알리기 전에는 구독하지 않고, 알리면 우선순위가 높은 두 종목만 구독하며 한 종목의 여러 채널은 한 종목이다", async () => {
    const { harness, limits, rejected } = await connect("visitor");
    harness.open();
    expect(harness.sent()).toEqual([]);

    harness.reply({ type: "symbol_limit", symbols: 2 });

    expect(sentIds(harness, "subscribe")).toEqual(ids(TRADES_A, PROGRAM_A, BARS_A, BOOK_B));
    expect(rejected()).toEqual(ids(QUOTE_C));
    expect(limits).toEqual([2]);
  });

  test("한도 메시지를 모르는 허브면 1초 뒤 지금 한도로 구독한다", async () => {
    const { harness, limits } = await connect("visitor");
    harness.open();
    harness.advance(SYMBOL_LIMIT_WAIT_MS - 1);
    expect(harness.sent()).toEqual([]);

    harness.advance(1);

    expect(sentIds(harness, "subscribe")).toEqual(ids(...WANTS));
    expect(limits).toEqual([]);
  });

  test("열림 제한 시간 직전에 열린 연결은 한도를 기다리는 동안 닫지 않는다", async () => {
    const { harness } = await connect("visitor");
    harness.advance(SOCKET_OPEN_WAIT_MS - 1);
    harness.open();
    harness.advance(1);
    harness.advance(SYMBOL_LIMIT_WAIT_MS);

    expect(sentIds(harness, "subscribe")).toEqual(ids(...WANTS));
  });

  test("이어진 채 한도가 오르면 붙잡아 둔 종목을 바로 구독한다", async () => {
    const { harness, limits } = await connect("visitor");
    harness.open();
    harness.reply({ type: "symbol_limit", symbols: 1 });
    expect(sentIds(harness, "subscribe")).toEqual(ids(BOOK_B));

    harness.reply({ type: "symbol_limit", symbols: 3 });

    expect(sentIds(harness, "subscribe")).toEqual(ids(...WANTS));
    expect(limits).toEqual([1, 3]);
  });

  test("한도가 내려가도 받던 종목은 끊지 않고, 받던 종목에 창을 더하거나 닫아도 그대로 둔다", async () => {
    const { harness, stops, limits } = await connect("visitor");
    harness.open();
    harness.reply({ type: "symbol_limit", symbols: 3 });
    subscribed(harness, ...WANTS);

    harness.reply({ type: "symbol_limit", symbols: 1 });
    harness.feed.subscribe(stream("book", "005930"), () => undefined);
    stops.get(streamId(PROGRAM_A))!();

    expect(sentIds(harness, "unsubscribe")).toEqual(ids(PROGRAM_A));
    expect(countSent(harness, "subscribe", stream("book", "005930"))).toBe(1);
    expect(limits).toEqual([3, 1]);
  });

  test("한도가 내려간 뒤 새 종목을 열면 그때 새 한도 안에서 우선순위가 높은 종목만 남긴다", async () => {
    const { harness } = await connect("visitor", [quote("000001"), quote("000002"), quote("000003")]);
    harness.open();
    harness.reply({ type: "symbol_limit", symbols: 3 });
    harness.reply({ type: "symbol_limit", symbols: 1 });

    harness.feed.subscribe(stream("book", "000009"), () => undefined);

    expect(sentIds(harness, "unsubscribe")).toEqual(ids(quote("000001"), quote("000002"), quote("000003")));
    expect(countSent(harness, "subscribe", stream("book", "000009"))).toBe(1);
  });

  test.each<FeedRejectReason>(["not_collected", "unknown_symbol", "unsupported_stream"])("한도가 아닌 이유(%s)로 거절된 종목은 방문자의 자리를 쓰지 않는다", async (reason) => {
    const outside = [stream("book", "000009"), stream("book", "000008")];
    const { harness } = await connect("visitor", [...outside, quote("000001")]);
    harness.open();
    harness.reply({ type: "symbol_limit", symbols: 2 });
    expect(countSent(harness, "subscribe", quote("000001"))).toBe(0);

    refuse(harness, reason, ...outside);

    expect(countSent(harness, "subscribe", quote("000001"))).toBe(1);
    harness.feed.subscribe(quote("000002"), () => undefined);
    harness.feed.subscribe(quote("000003"), () => undefined);
    expect([countSent(harness, "subscribe", quote("000002")), countSent(harness, "subscribe", quote("000003"))]).toEqual([1, 0]);
  });

  test("한도를 늦게 들어 허브가 거절한 종목도 우선순위가 높으면 자리를 되찾는다", async () => {
    const book = stream("book", "000009");
    const trades = stream("trades", "000009");
    const { harness } = await connect("visitor", [quote("000001"), quote("000002"), quote("000003"), book, trades]);
    harness.open();
    harness.advance(SYMBOL_LIMIT_WAIT_MS);
    harness.reply({ type: "symbol_limit", symbols: 2 });
    subscribed(harness, quote("000001"), quote("000002"));

    refuse(harness, "subscription_limit", quote("000003"), book, trades);

    expect(sentIds(harness, "unsubscribe")).toEqual(ids(quote("000002")));
    expect([countSent(harness, "subscribe", book), countSent(harness, "subscribe", trades), countSent(harness, "subscribe", quote("000003"))]).toEqual([2, 2, 1]);
  });

  test("한도 변경과 엇갈려 거절된 종목은 한도가 다시 오르면 구독한다", async () => {
    const { harness } = await connect("visitor", [quote("000001"), quote("000002")]);
    harness.open();
    harness.reply({ type: "symbol_limit", symbols: 3 });
    subscribed(harness, quote("000001"), quote("000002"));
    harness.feed.subscribe(quote("000003"), () => undefined);
    harness.reply({ type: "symbol_limit", symbols: 2 });
    refuse(harness, "subscription_limit", quote("000003"));

    harness.reply({ type: "symbol_limit", symbols: 3 });

    expect(countSent(harness, "subscribe", quote("000003"))).toBe(2);
    expect(sentIds(harness, "unsubscribe")).toEqual([]);
  });

  test("허브가 거듭 거절해도 같은 종목을 끝없이 다시 구독하지 않는다", async () => {
    const book = stream("book", "000009");
    const { harness } = await connect("visitor", [quote("000001"), book]);
    harness.open();
    harness.reply({ type: "symbol_limit", symbols: 1 });
    for (let round = 0; round < 5; round++) refuse(harness, "subscription_limit", book);

    expect(countSent(harness, "subscribe", book)).toBe(1);
  });

  test("한도를 내렸다가 받는 종목 수보다 적게 올려도 받던 종목은 끊지 않는다", async () => {
    const { harness } = await connect("visitor");
    harness.open();
    harness.reply({ type: "symbol_limit", symbols: 3 });
    harness.reply({ type: "symbol_limit", symbols: 1 });

    harness.reply({ type: "symbol_limit", symbols: 2 });

    expect(sentIds(harness, "unsubscribe")).toEqual([]);
  });

  test("다시 이은 연결도 한도를 받을 때까지 구독하지 않는다", async () => {
    const { harness } = await connect("visitor");
    harness.open();
    harness.reply({ type: "symbol_limit", symbols: 2 });
    harness.close();
    harness.advance(RECONNECT_DELAYS_MS[0]);
    await harness.flush();
    harness.open();
    expect(harness.sent()).toEqual([]);

    harness.reply({ type: "symbol_limit", symbols: 2 });

    expect(sentIds(harness, "subscribe")).toEqual(ids(TRADES_A, PROGRAM_A, BARS_A, BOOK_B));
  });

  test("나중에 붙은 탭은 아는 한도를 바로 받는다", async () => {
    const { harness } = await connect("visitor");
    harness.open();
    harness.reply({ type: "symbol_limit", symbols: 2 });
    const limits: number[] = [];

    harness.addTab().feed.watchSymbolLimit((symbols) => limits.push(symbols));

    expect(limits).toEqual([2]);
  });
});

describe("계정 연결의 종목 한도", () => {
  test("다른 브라우저와 몫을 나눠 허브가 거절한 종목을 되풀이해 구독하지 않는다", async () => {
    const { harness } = await connect("account", [quote("000001"), quote("000002")]);
    harness.open();
    subscribed(harness, quote("000001"));

    refuse(harness, "subscription_limit", quote("000002"));
    harness.feed.subscribe(quote("000003"), () => undefined);

    expect(countSent(harness, "subscribe", quote("000002"))).toBe(1);
  });

  test("한도 메시지를 기다리지 않고 100종목까지 구독한다", async () => {
    const quotes = Array.from({ length: ACCOUNT_SYMBOL_QUOTA + 1 }, (_, n) => stream("quote", String(100_000 + n)));
    const { harness, rejected } = await connect("account", quotes);

    harness.open();

    expect(sentIds(harness, "subscribe")).toHaveLength(ACCOUNT_SYMBOL_QUOTA);
    expect(rejected()).toHaveLength(1);
  });
});
