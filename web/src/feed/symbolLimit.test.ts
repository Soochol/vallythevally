import { describe, expect, test } from "vitest";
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

  test("이어진 채 한도가 내려가면 받던 종목은 끊지 않고 다음에 구독이 바뀔 때 새 한도로 고른다", async () => {
    const { harness, stops, limits } = await connect("visitor");
    harness.open();
    harness.reply({ type: "symbol_limit", symbols: 3 });

    harness.reply({ type: "symbol_limit", symbols: 1 });
    expect(sentIds(harness, "unsubscribe")).toEqual([]);
    expect(limits).toEqual([3, 1]);

    stops.get(streamId(PROGRAM_A))!();

    expect(sentIds(harness, "unsubscribe")).toEqual(ids(PROGRAM_A, TRADES_A, BARS_A, QUOTE_C));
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
  test("한도 메시지를 기다리지 않고 100종목까지 구독한다", async () => {
    const quotes = Array.from({ length: ACCOUNT_SYMBOL_QUOTA + 1 }, (_, n) => stream("quote", String(100_000 + n)));
    const { harness, rejected } = await connect("account", quotes);

    harness.open();

    expect(sentIds(harness, "subscribe")).toHaveLength(ACCOUNT_SYMBOL_QUOTA);
    expect(rejected()).toHaveLength(1);
  });
});
