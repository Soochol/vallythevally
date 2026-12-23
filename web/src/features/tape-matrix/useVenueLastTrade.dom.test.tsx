// @vitest-environment happy-dom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { QuoteState } from "../../api/generated/contract/QuoteState";
import type { ServerMessage } from "../../api/generated/ServerMessage";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Venue } from "../../api/generated/Venue";
import type { HubEvent, StreamRef } from "../../feed/protocol";
import { liveExpected } from "../../stores/liveExpected";
import { marketSocket } from "../../stores/realtime";
import { useVenueLastTrade, type VenueLastTrade } from "./useVenueLastTrade";

type FeedListener = (message: ServerMessage) => void;

const subscriptions: { symbol: string; kind: string; venue: Venue | undefined; listener: FeedListener; unsubscribe: ReturnType<typeof vi.fn> }[] = [];
let latest: VenueLastTrade | null = null;
const quoteStreams = new Map<(event: HubEvent) => void, StreamRef>();
let seq = 100_000;
const freshCode = () => String((seq += 1)) as SymbolCode;

const sendQuote = (code: string, venue: Venue, second: number, price: number, previousClose = 69_000) =>
  act(() => {
    const data: QuoteState = { atMs: second * 1000 + 500, price, previousClose, open: 0, high: 0, low: 0, volume: 0, tradedWon: 0 };
    for (const [handler, stream] of [...quoteStreams]) {
      if (stream.symbol === code && stream.venue === venue) handler({ type: "frame", stream, frame: { kind: "delta", venue, symbol: 0, sequence: 1, body: { channel: "quote", data } } });
    }
  });

function Probe({ code, venue, enabled }: { code: SymbolCode; venue: Venue; enabled: boolean }) {
  latest = useVenueLastTrade(code, venue, enabled);
  return null;
}

const tradesMessage = (code: string, venue: Venue, trades: { t: number; price: number }[]) =>
  ({ type: "feed_trades", symbol: code, venue, trades: trades.map((trade) => ({ ...trade, qty: 1, venue })) }) as unknown as ServerMessage;

beforeEach(() => {
  latest = null;
  subscriptions.length = 0;
  quoteStreams.clear();
  liveExpected.route({
    subscribe: (ref, handler) => {
      quoteStreams.set(handler, ref);
      return () => void quoteStreams.delete(handler);
    },
  });
  vi.spyOn(marketSocket, "subscribeFeed").mockImplementation(((sub: { symbol: string; kind: string; venue?: Venue }, listener: FeedListener) => {
    const unsubscribe = vi.fn();
    subscriptions.push({ symbol: sub.symbol, kind: sub.kind, venue: sub.venue, listener, unsubscribe });
    return unsubscribe;
  }) as unknown as typeof marketSocket.subscribeFeed);
});

afterEach(() => {
  cleanup();
  liveExpected.route(null);
  vi.restoreAllMocks();
});

describe("useVenueLastTrade", () => {
  it("꺼져 있으면 체결 구독을 열지 않는다", () => {
    render(<Probe code={"005930" as SymbolCode} venue="krx" enabled={false} />);
    expect(subscriptions).toHaveLength(0);
    expect(latest).toBeNull();
  });

  it("켜지면 그 거래소의 체결만 구독하고 가장 늦은 체결을 가진다", () => {
    render(<Probe code={"005930" as SymbolCode} venue="nxt" enabled />);
    expect(subscriptions.map((s) => [s.symbol, s.kind, s.venue])).toEqual([["005930", "trades", "nxt"]]);
    act(() => subscriptions[0]!.listener(tradesMessage("005930", "nxt", [{ t: 10, price: 69_900 }, { t: 12, price: 70_000 }, { t: 11, price: 69_950 }])));
    expect(latest).toEqual({ price: 70_000, t: 12, previousClose: null });
  });

  it("체결 테이프 없이 시세만 와도 그 값과 전일 종가를 가진다", () => {
    const code = freshCode();
    render(<Probe code={code} venue="nxt" enabled />);
    sendQuote(code, "nxt", 10, 70_200);
    expect(latest).toEqual({ price: 70_200, t: 10, previousClose: 69_000 });
  });

  it("전일 종가가 없는 시세는 전일 종가를 비운다", () => {
    const code = freshCode();
    render(<Probe code={code} venue="krx" enabled />);
    sendQuote(code, "krx", 10, 70_200, 0);
    expect(latest).toEqual({ price: 70_200, t: 10, previousClose: null });
  });

  it.each([
    ["시세보다 늦은 체결", 11, { price: 70_300, t: 11, previousClose: null }],
    ["시세보다 이른 체결", 9, { price: 70_200, t: 10, previousClose: 69_000 }],
    ["시세와 같은 초의 체결", 10, { price: 70_200, t: 10, previousClose: 69_000 }],
  ])("%s이 오면 늦은 쪽을, 같으면 시세를 가진다", (_name, second, expected) => {
    const code = freshCode();
    render(<Probe code={code} venue="krx" enabled />);
    sendQuote(code, "krx", 10, 70_200);
    act(() => subscriptions[0]!.listener(tradesMessage(code, "krx", [{ t: second, price: 70_300 }])));
    expect(latest).toEqual(expected);
  });

  it("다른 거래소의 시세는 반영하지 않는다", () => {
    const code = freshCode();
    render(<Probe code={code} venue="nxt" enabled />);
    sendQuote(code, "krx", 10, 70_200);
    expect(latest).toBeNull();
  });

  it("거래소나 종목이 바뀌면 이전 시세를 내놓지 않고 이전 시세 구독을 닫는다", () => {
    const code = freshCode();
    const view = render(<Probe code={code} venue="krx" enabled />);
    sendQuote(code, "krx", 10, 70_200);
    view.rerender(<Probe code={code} venue="nxt" enabled />);
    expect(latest).toBeNull();
    expect([...quoteStreams.values()].map((ref) => `${ref.channel}:${ref.venue}`)).toEqual(["quote:nxt"]);
    view.rerender(<Probe code={freshCode()} venue="nxt" enabled />);
    expect(latest).toBeNull();
  });

  it("꺼져 있으면 시세도 구독하지 않는다", () => {
    render(<Probe code={freshCode()} venue="nxt" enabled={false} />);
    expect(quoteStreams.size).toBe(0);
  });

  it("다른 메시지는 무시한다", () => {
    render(<Probe code={"005930" as SymbolCode} venue="nxt" enabled />);
    act(() => subscriptions[0]!.listener({ type: "pong" } as unknown as ServerMessage));
    expect(latest).toBeNull();
  });

  it("거래소나 종목이 바뀌면 이전 거래소의 체결을 내놓지 않고 이전 구독을 닫는다", () => {
    const view = render(<Probe code={"005930" as SymbolCode} venue="krx" enabled />);
    act(() => subscriptions[0]!.listener(tradesMessage("005930", "krx", [{ t: 5, price: 70_100 }])));
    expect(latest).toEqual({ price: 70_100, t: 5, previousClose: null });
    view.rerender(<Probe code={"005930" as SymbolCode} venue="nxt" enabled />);
    expect(latest).toBeNull();
    expect(subscriptions[0]!.unsubscribe).toHaveBeenCalledTimes(1);
    expect(subscriptions[1]).toMatchObject({ symbol: "005930", venue: "nxt" });
    view.rerender(<Probe code={"000660" as SymbolCode} venue="nxt" enabled />);
    expect(latest).toBeNull();
  });

  it("꺼지면 구독을 닫는다", () => {
    const view = render(<Probe code={"005930" as SymbolCode} venue="krx" enabled />);
    view.rerender(<Probe code={"005930" as SymbolCode} venue="krx" enabled={false} />);
    expect(subscriptions[0]!.unsubscribe).toHaveBeenCalledTimes(1);
  });
});
