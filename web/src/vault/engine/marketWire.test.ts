import { describe, expect, test } from "vitest";
import { decodeMarketBatch, encodeMarketBatch, MARKET_WIRE_VERSION } from "./marketWire";
import type { EngineMarketData } from "./types";

describe("직결 시세 이진 전송 코덱", () => {
  test("체결·호가·프로그램·거래원 배치를 단일 ArrayBuffer로 왕복한다", () => {
    const batch: readonly EngineMarketData[] = [
      {
        type: "trades",
        symbol: "005930",
        venue: "combined",
        prints: [
          { atMs: 1_762_650_000_123, price: 70_100, quantity: 15, side: "buy", venue: "krx" },
          { atMs: 1_762_650_000_456, price: 70_000, quantity: 4, side: "sell", venue: "nxt" },
        ],
      },
      {
        type: "book",
        symbol: "000660",
        venue: "krx",
        state: {
          atMs: 1_762_650_001_000,
          asks: [{ price: 201_000, quantity: 120 }, { price: 201_500, quantity: 340 }],
          bids: [{ price: 200_500, quantity: 500 }],
          totalAskQuantity: 12_345,
          totalBidQuantity: 67_890,
          expected: { price: 200_800, quantity: 99 },
        },
      },
      {
        type: "book",
        symbol: "0008R0",
        venue: "nxt",
        state: {
          atMs: 1_762_650_002_000,
          asks: [],
          bids: [],
          totalAskQuantity: 0,
          totalBidQuantity: 0,
          expected: null,
        },
      },
      {
        type: "program",
        symbol: "005930",
        rows: [
          { atMs: 1_762_650_003_000, price: 70_200, sellQty: 100, sellAmountMw: 7, buyQty: 250, buyAmountMw: 17, netQty: 150, netQtyChange: 50, netAmountMw: 10, netAmountChangeMw: -3 },
          { atMs: 1_762_650_004_000, price: null, sellQty: 0, sellAmountMw: 0, buyQty: 0, buyAmountMw: 0, netQty: -10, netQtyChange: -10, netAmountMw: -1, netAmountChangeMw: -1 },
        ],
      },
      {
        type: "brokers",
        symbol: "005930",
        state: {
          atMs: 1_762_650_005_000,
          sells: [{ code: "001", name: "한국투자증권", cumulativeQty: 1_000, changeQty: -50 }],
          buys: [{ code: "002", name: "미래에셋", cumulativeQty: 2_000, changeQty: 120 }],
          foreignNet: -400,
          foreignChange: null,
        },
      },
      {
        type: "book",
        symbol: "한글종목",
        venue: "combined",
        state: { atMs: 1, asks: [], bids: [], totalAskQuantity: 0, totalBidQuantity: 0, expected: null },
      },
    ];
    const encoded = encodeMarketBatch(batch);
    expect(new Uint8Array(encoded)[0]).toBe(MARKET_WIRE_VERSION);
    expect(decodeMarketBatch(encoded)).toEqual(batch);
  });

  test("빈 배치도 정상 왕복하고 u8 상한 초과 문자열은 RangeError를 낸다", () => {
    const encoded = encodeMarketBatch([]);
    expect(encoded.byteLength).toBe(3);
    expect(decodeMarketBatch(encoded)).toEqual([]);
    expect(() =>
      encodeMarketBatch([{ type: "book", symbol: "A".repeat(256), venue: "combined", state: { atMs: 1, asks: [], bids: [], totalAskQuantity: 0, totalBidQuantity: 0, expected: null } }]),
    ).toThrow(RangeError);
  });

  test("판 불일치·잘린 버퍼·남은 바이트·잘못된 태그·열거·플래그는 null로 거절한다", () => {
    const bookBytes = new Uint8Array(
      encodeMarketBatch([
        { type: "book", symbol: "005930", venue: "combined", state: { atMs: 1, asks: [], bids: [], totalAskQuantity: 1, totalBidQuantity: 2, expected: null } },
      ]),
    );
    const badVersion = bookBytes.slice();
    badVersion[0] = 99;
    expect(decodeMarketBatch(badVersion.buffer)).toBeNull();
    expect(decodeMarketBatch(bookBytes.slice(0, bookBytes.length - 1).buffer)).toBeNull();
    const extra = new Uint8Array(bookBytes.length + 1);
    extra.set(bookBytes);
    expect(decodeMarketBatch(extra.buffer)).toBeNull();
    const badTag = bookBytes.slice();
    badTag[3] = 77;
    expect(decodeMarketBatch(badTag.buffer)).toBeNull();
    const badVenue = bookBytes.slice();
    badVenue[11] = 9;
    expect(decodeMarketBatch(badVenue.buffer)).toBeNull();
    const badExpected = bookBytes.slice();
    badExpected[38] = 2;
    expect(decodeMarketBatch(badExpected.buffer)).toBeNull();

    const tradeBytes = new Uint8Array(
      encodeMarketBatch([{ type: "trades", symbol: "005930", venue: "combined", prints: [{ atMs: 1, price: 70_000, quantity: 1, side: "buy", venue: "krx" }] }]),
    );
    const badSide = tradeBytes.slice();
    badSide[tradeBytes.length - 2] = 9;
    expect(decodeMarketBatch(badSide.buffer)).toBeNull();
    const badPrintVenue = tradeBytes.slice();
    badPrintVenue[tradeBytes.length - 1] = 9;
    expect(decodeMarketBatch(badPrintVenue.buffer)).toBeNull();

    const programBytes = new Uint8Array(
      encodeMarketBatch([{ type: "program", symbol: "005930", rows: [{ atMs: 1, price: null, sellQty: 0, sellAmountMw: 0, buyQty: 0, buyAmountMw: 0, netQty: 0, netQtyChange: 0, netAmountMw: 0, netAmountChangeMw: 0 }] }]),
    );
    const badHasPrice = programBytes.slice();
    badHasPrice[21] = 2;
    expect(decodeMarketBatch(badHasPrice.buffer)).toBeNull();

    const brokersBytes = new Uint8Array(
      encodeMarketBatch([{ type: "brokers", symbol: "005930", state: { atMs: 1, sells: [], buys: [], foreignNet: null, foreignChange: null } }]),
    );
    const badFlags = brokersBytes.slice();
    badFlags[brokersBytes.length - 1] = 4;
    expect(decodeMarketBatch(badFlags.buffer)).toBeNull();
  });
});
