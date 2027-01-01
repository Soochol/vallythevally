import { describe, expect, it } from "vitest";
import type { QuoteState } from "../api/generated/contract/QuoteState";
import type { HubEvent, StreamRef } from "./protocol";
import { afterExpectedEvent, afterTradeEvent, NO_SYMBOL_PRICE, shownExpected, type SymbolPrice, symbolPriceStreams } from "./symbolPrice";

const CODE = "005930";
const TRADE: StreamRef = { channel: "quote", venue: "combined", symbol: CODE };
const EXPECTED: StreamRef = { channel: "expected", venue: "combined", symbol: CODE };
const AT = Date.parse("2026-11-18T09:10:00+09:00");

const quote = (over: Partial<QuoteState>): QuoteState => ({ atMs: AT, price: 70_000, previousClose: 69_000, open: 0, high: 0, low: 0, volume: 100, tradedWon: 0, ...over });
const trade = (over: Partial<QuoteState>, venue: "combined" | "krx" = "combined"): HubEvent => ({ type: "frame", stream: TRADE, frame: { kind: "delta", venue, symbol: 0, sequence: 1, body: { channel: "quote", data: quote(over) } } });
const expectedAt = (price: number, atMs: number): HubEvent => ({ type: "frame", stream: EXPECTED, frame: { kind: "delta", venue: "combined", symbol: 0, sequence: 1, body: { channel: "expected", data: { atMs, price, previousClose: 69_000, volume: 10 } } } }) as HubEvent;
const link = (stream: StreamRef, live: boolean): HubEvent => ({ type: "link", stream, live, atMs: AT });
const refused = (stream: StreamRef): HubEvent => ({ type: "rejected", stream, reason: "not_collected" });

const traded = (...events: HubEvent[]): SymbolPrice => events.reduce((price, event) => afterTradeEvent(price, event, "combined"), NO_SYMBOL_PRICE);

describe("종목의 지금 가격", () => {
  it("NXT에는 예상체결가 구독이 없다", () => {
    expect(symbolPriceStreams(CODE, "nxt").expected).toBeNull();
    expect(symbolPriceStreams(CODE, "krx")).toEqual({ trade: { channel: "quote", venue: "krx", symbol: CODE }, expected: EXPECTED });
  });

  it("앞선 체결과 다른 거래소의 체결은 지금 가격을 되돌리지 않는다", () => {
    expect(traded(trade({ price: 70_100 }), trade({ atMs: AT - 1_000, price: 69_900 })).trade?.price).toBe(70_100);
    expect(traded(trade({ price: 70_100, volume: 200 }), trade({ price: 69_900, volume: 199 })).trade?.price).toBe(70_100);
    expect(traded(trade({ price: 70_100 }), trade({ atMs: AT + 1_000, price: 69_900 }, "krx")).trade?.price).toBe(70_100);
  });

  it("전일 종가가 빠진 체결은 같은 날 받은 전일 종가를 잇는다", () => {
    expect(traded(trade({}), trade({ atMs: AT + 1_000, previousClose: 0 })).trade?.previousClose).toBe(69_000);
    expect(traded(trade({}), trade({ atMs: AT + 86_400_000, previousClose: 0 })).trade?.previousClose).toBe(0);
  });

  it("체결 줄이 끊기면 가격은 남기고, 체결을 다시 받으면 이어진다", () => {
    const lost = traded(trade({}), link(TRADE, false));
    expect(lost).toMatchObject({ tradeLink: "lost", trade: { price: 70_000 } });
    expect(afterTradeEvent(lost, trade({ atMs: AT + 1_000, price: 70_500 }), "combined")).toMatchObject({ tradeLink: "live", trade: { price: 70_500 } });
  });

  it.each([
    ["체결 줄이 끊기면", (price: SymbolPrice) => afterTradeEvent(price, link(TRADE, false), "combined")],
    ["체결 구독이 거절되면", (price: SymbolPrice) => afterTradeEvent(price, refused(TRADE), "combined")],
    ["예상체결가 줄이 끊기면", (price: SymbolPrice) => afterExpectedEvent(price, link(EXPECTED, false))],
    ["예상체결가 구독이 거절되면", (price: SymbolPrice) => afterExpectedEvent(price, refused(EXPECTED))],
  ])("%s 예상체결가를 보이지 않는다", (_, lose) => {
    const price = afterExpectedEvent(traded(trade({})), expectedAt(71_000, AT));
    expect(shownExpected(price)?.price).toBe(71_000);
    expect(shownExpected(lose(price))).toBeNull();
  });
});
