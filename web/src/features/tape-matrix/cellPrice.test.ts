import { describe, expect, test } from "vitest";
import type { Quote } from "../../api/generated/Quote";
import { cellPriceOf, type CellPriceSources } from "./cellPrice";

const quote = (price: number, change: number, over: Partial<Quote> = {}): Quote => ({ symbol: "005930", price, change, changeRate: (change / (price - change)) * 100, volume: 10, t: 100, source: "realtime", venue: "combined", ...over });
const sources = (over: Partial<CellPriceSources>): CellPriceSources => ({ venue: "combined", followed: null, lastTrade: null, feed: { lastPrice: null, lastPriceAt: null, previousClose: null }, expected: null, ...over });
const row = (shown: Quote, lastTrade?: Quote) => ({ quote: shown, limited: false, stale: false, ...(lastTrade && { lastTrade }) });

describe("칸에 보일 가격", () => {
  test("관심종목과 같은 거래소면 그 시세를 쓴다", () => {
    expect(cellPriceOf(sources({ followed: row(quote(110, 10)), feed: { lastPrice: 105, lastPriceAt: 90, previousClose: 99 } }))).toMatchObject({ headPrice: 110, headRate: 10, prevClose: 100, expectedQuote: null, expectedBase: 100 });
  });

  test("다른 거래소의 시세는 쓰지 않고 호가 자료의 값으로 채운다", () => {
    expect(cellPriceOf(sources({ followed: row(quote(110, 10, { venue: "nxt" })), feed: { lastPrice: 105, lastPriceAt: 90, previousClose: 100 } }))).toMatchObject({ headPrice: 105, headRate: 5, prevClose: 100 });
  });

  test("예상체결가가 앞서고 등락률의 기준은 예상체결가의 전일 종가다", () => {
    const expected = quote(120, 20, { source: "expected" });
    expect(cellPriceOf(sources({ followed: row(expected, quote(110, 5)) }))).toMatchObject({ lastPrice: 110, headPrice: 120, headRate: 20, prevClose: 105, expectedQuote: expected, expectedBase: 100 });
  });

  test("체결이 알려 준 전일 종가는 그 체결을 보일 때만 쓴다", () => {
    const lastTrade = { price: 110, t: 90, previousClose: 100 };
    expect(cellPriceOf(sources({ lastTrade, feed: { lastPrice: 110, lastPriceAt: 90, previousClose: 50 } })).prevClose).toBe(100);
    expect(cellPriceOf(sources({ lastTrade, feed: { lastPrice: 112, lastPriceAt: 95, previousClose: 50 } })).prevClose).toBe(50);
  });

  test("아무 자료도 없으면 비운다", () => {
    expect(cellPriceOf(sources({}))).toEqual({ lastPrice: null, prevClose: null, headPrice: null, headRate: null, expectedQuote: null, expectedBase: null });
  });
});
