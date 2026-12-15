// @vitest-environment happy-dom
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ServerMessage } from "../../api/generated/ServerMessage";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Venue } from "../../api/generated/Venue";
import type { LastTrade } from "../../feed/tradeTape";
import { marketSocket } from "../../stores/realtime";
import { useVenueLastTrade } from "./useVenueLastTrade";

type FeedListener = (message: ServerMessage) => void;

const subscriptions: { symbol: string; kind: string; venue: Venue | undefined; listener: FeedListener; unsubscribe: ReturnType<typeof vi.fn> }[] = [];
let latest: LastTrade | null = null;

function Probe({ code, venue, enabled }: { code: SymbolCode; venue: Venue; enabled: boolean }) {
  latest = useVenueLastTrade(code, venue, enabled);
  return null;
}

const tradesMessage = (code: string, venue: Venue, trades: { t: number; price: number }[]) =>
  ({ type: "feed_trades", symbol: code, venue, trades: trades.map((trade) => ({ ...trade, qty: 1, venue })) }) as unknown as ServerMessage;

beforeEach(() => {
  latest = null;
  subscriptions.length = 0;
  vi.spyOn(marketSocket, "subscribeFeed").mockImplementation(((sub: { symbol: string; kind: string; venue?: Venue }, listener: FeedListener) => {
    const unsubscribe = vi.fn();
    subscriptions.push({ symbol: sub.symbol, kind: sub.kind, venue: sub.venue, listener, unsubscribe });
    return unsubscribe;
  }) as unknown as typeof marketSocket.subscribeFeed);
});

afterEach(() => vi.restoreAllMocks());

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
    expect(latest).toEqual({ price: 70_000, t: 12 });
  });

  it("다른 메시지는 무시한다", () => {
    render(<Probe code={"005930" as SymbolCode} venue="nxt" enabled />);
    act(() => subscriptions[0]!.listener({ type: "pong" } as unknown as ServerMessage));
    expect(latest).toBeNull();
  });

  it("거래소나 종목이 바뀌면 이전 거래소의 체결을 내놓지 않고 이전 구독을 닫는다", () => {
    const view = render(<Probe code={"005930" as SymbolCode} venue="krx" enabled />);
    act(() => subscriptions[0]!.listener(tradesMessage("005930", "krx", [{ t: 5, price: 70_100 }])));
    expect(latest).toEqual({ price: 70_100, t: 5 });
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
