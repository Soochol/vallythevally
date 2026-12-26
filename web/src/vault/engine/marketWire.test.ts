import { describe, expect, test } from "vitest";
import { decodeMarketBatch, joinMarketItems, MARKET_WIRE_VERSION, skimMarketBatch } from "./marketWire";
import { encodeMarketBatch } from "./marketWireEncode.testkit";
import type { EngineMarketData } from "./types";

describe("직결 시세 이진 전송 코덱", () => {
  test("체결·호가·현재가·프로그램·거래원 배치를 단일 ArrayBuffer로 왕복한다", () => {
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
        type: "quote",
        symbol: "005930",
        venue: "combined",
        state: {
          atMs: 1_762_650_000_456,
          price: 70_000,
          previousClose: 69_500,
          open: 69_800,
          high: 70_300,
          low: 69_600,
          volume: 12_345_678,
          tradedWon: 864_197_460_000,
        },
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
          extractedRange: { maxAsk: 205_000, minBid: 196_000 },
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
          extractedRange: { maxAsk: 72_000 },
        },
      },
      {
        type: "book",
        symbol: "035420",
        venue: "nxt",
        state: {
          atMs: 1_762_650_002_500,
          asks: [],
          bids: [{ price: 200_000, quantity: 10 }],
          totalAskQuantity: 0,
          totalBidQuantity: 10,
          expected: null,
          extractedRange: { minBid: 195_000 },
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
        type: "index",
        symbol: "IDX:001",
        state: { atMs: 1_762_650_000_789, levelCenti: 254_321, changeCenti: 1_234, cumulativeVolume: 456_789_012 },
      },
      {
        type: "index",
        symbol: "IDX:101",
        state: { atMs: 1_762_650_000_890, levelCenti: 85_010, changeCenti: -567, cumulativeVolume: 123_456 },
      },
      {
        type: "index",
        symbol: "IDX:001",
        state: { atMs: 1_762_650_000_999, levelCenti: 254_400, changeCenti: null, cumulativeVolume: 456_790_000 },
      },
      {
        type: "after_hours",
        symbol: "005930",
        state: { atMs: 1_762_650_000_000, totalAsk: 13_770, totalBid: 0 },
      },
      {
        type: "expected",
        symbol: "069500",
        state: { atMs: 1_762_650_000_000, price: 35_700, previousClose: 35_200 },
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
    const badBookFlags = bookBytes.slice();
    badBookFlags[38] = 0x08;
    expect(decodeMarketBatch(badBookFlags.buffer)).toBeNull();
    expect(skimMarketBatch(badBookFlags)).toBeNull();

    const v2BadExpected = bookBytes.slice();
    v2BadExpected[0] = 2;
    v2BadExpected[38] = 2;
    expect(decodeMarketBatch(v2BadExpected.buffer)).toBeNull();
    expect(skimMarketBatch(v2BadExpected)).toBeNull();

    const tradeBytes = new Uint8Array(
      encodeMarketBatch([{ type: "trades", symbol: "005930", venue: "combined", prints: [{ atMs: 1, price: 70_000, quantity: 1, side: "buy", venue: "krx" }] }]),
    );
    const badSide = tradeBytes.slice();
    badSide[tradeBytes.length - 11] = 9;
    expect(decodeMarketBatch(badSide.buffer)).toBeNull();
    const badPrintVenue = tradeBytes.slice();
    badPrintVenue[tradeBytes.length - 10] = 9;
    expect(decodeMarketBatch(badPrintVenue.buffer)).toBeNull();
    const badTradeFlags = tradeBytes.slice();
    badTradeFlags[tradeBytes.length - 9] = 4;
    expect(decodeMarketBatch(badTradeFlags.buffer)).toBeNull();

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

    const quoteBytes = new Uint8Array(
      encodeMarketBatch([{ type: "quote", symbol: "005930", venue: "combined", state: { atMs: 1, price: 70_000, previousClose: 69_000, open: 69_500, high: 70_200, low: 69_100, volume: 100, tradedWon: 7_000_000 } }]),
    );
    expect(decodeMarketBatch(quoteBytes.slice(0, quoteBytes.length - 1).buffer)).toBeNull();
    expect(skimMarketBatch(quoteBytes.subarray(0, quoteBytes.length - 1))).toBeNull();
    const badQuoteVenue = quoteBytes.slice();
    badQuoteVenue[11] = 9;
    expect(decodeMarketBatch(badQuoteVenue.buffer)).toBeNull();
    expect(skimMarketBatch(badQuoteVenue)).toBeNull();

    const indexBytes = new Uint8Array(
      encodeMarketBatch([{ type: "index", symbol: "IDX:001", state: { atMs: 1, levelCenti: 254_321, changeCenti: -1_234, cumulativeVolume: 100 } }]),
    );
    expect(decodeMarketBatch(indexBytes.slice(0, indexBytes.length - 1).buffer)).toBeNull();
    expect(skimMarketBatch(indexBytes.subarray(0, indexBytes.length - 1))).toBeNull();
    const badHasChange = indexBytes.slice();
    badHasChange[3 + 1 + 1 + "IDX:001".length + 12] = 2;
    expect(decodeMarketBatch(badHasChange.buffer)).toBeNull();
    expect(skimMarketBatch(badHasChange)).toBeNull();

    const afterHoursBytes = new Uint8Array(encodeMarketBatch([{ type: "after_hours", symbol: "005930", state: { atMs: 1, totalAsk: 10, totalBid: 20 } }]));
    expect(decodeMarketBatch(afterHoursBytes.slice(0, afterHoursBytes.length - 1).buffer)).toBeNull();
    expect(skimMarketBatch(afterHoursBytes.subarray(0, afterHoursBytes.length - 1))).toBeNull();
  });

  test("skimMarketBatch와 joinMarketItems는 항목 바이트만 훑어 부분집합·오프셋 0 아님·잘린 입력을 다룬다", () => {
    const batch: EngineMarketData[] = [
      { type: "book", symbol: "005930", venue: "combined", state: { atMs: 10, asks: [{ price: 70_100, quantity: 5 }], bids: [{ price: 70_000, quantity: 6 }], totalAskQuantity: 5, totalBidQuantity: 6, expected: null } },
      { type: "quote", symbol: "005930", venue: "combined", state: { atMs: 15, price: 70_100, previousClose: 70_000, open: 70_000, high: 70_200, low: 69_900, volume: 100, tradedWon: 7_010_000 } },
      { type: "index", symbol: "IDX:001", state: { atMs: 18, levelCenti: 254_321, changeCenti: -1_234, cumulativeVolume: 456_789 } },
      { type: "trades", symbol: "000660", venue: "krx", prints: [{ atMs: 20, price: 200_000, quantity: 2, side: "buy", venue: "krx", strengthCenti: 11_234, sameTimeRatioCenti: 9_395 }] },
      { type: "program", symbol: "005930", rows: [{ atMs: 30, price: null, sellQty: 1, sellAmountMw: 1, buyQty: 2, buyAmountMw: 2, netQty: 1, netQtyChange: 0, netAmountMw: 1, netAmountChangeMw: 0 }] },
      { type: "after_hours", symbol: "005930", state: { atMs: 50, totalAsk: 10, totalBid: 20 } },
      { type: "brokers", symbol: "000660", state: { atMs: 40, sells: [{ code: "001", name: "한국", cumulativeQty: 10, changeQty: 1 }], buys: [], foreignNet: -5, foreignChange: null } },
    ];
    const raw = new Uint8Array(encodeMarketBatch(batch));
    const padded = new Uint8Array(raw.byteLength + 10);
    padded.set(raw, 7);
    const viewWithOffset = padded.subarray(7, 7 + raw.byteLength);
    expect(viewWithOffset.byteOffset).toBe(7);

    const refs = skimMarketBatch(viewWithOffset);
    expect(refs).not.toBeNull();
    expect(refs!.map((item) => [item.symbol, item.coalesceKey])).toEqual([
      ["005930", "book|005930|0"],
      ["005930", "quote|005930|0"],
      ["IDX:001", "index|IDX:001"],
      ["000660", null],
      ["005930", null],
      ["005930", "after_hours|005930"],
      ["000660", null],
    ]);
    expect(new Uint8Array(joinMarketItems(refs!))).toEqual(raw);

    const subset = refs!.filter((item) => item.symbol === "005930");
    expect(decodeMarketBatch(joinMarketItems(subset))).toEqual([batch[0], batch[1], batch[4], batch[5]]);

    expect(skimMarketBatch(raw.subarray(0, raw.byteLength - 1))).toBeNull();
    const extra = new Uint8Array(raw.byteLength + 1);
    extra.set(raw);
    expect(skimMarketBatch(extra)).toBeNull();
    const badTag = raw.slice();
    badTag[3] = 77;
    expect(skimMarketBatch(badTag)).toBeNull();

    const v1Book = encodeMarketBatch([batch[0]!]);
    const v1Bytes = new Uint8Array(v1Book);
    v1Bytes[0] = 1;
    const v1Refs = skimMarketBatch(v1Bytes)!;
    expect(() => joinMarketItems([v1Refs[0]!, refs![1]!])).toThrow(RangeError);
  });

  test("expected 항목은 종목마다 하나로 합치고 잘린 입력은 거절한다", () => {
    const item: EngineMarketData = { type: "expected", symbol: "005930", state: { atMs: 7, price: 71_000, previousClose: 70_000 } };
    const raw = new Uint8Array(encodeMarketBatch([item]));
    const refs = skimMarketBatch(raw)!;
    expect(refs.map((ref) => ref.coalesceKey)).toEqual(["expected|005930"]);
    expect(decodeMarketBatch(joinMarketItems(refs))).toEqual([item]);
    expect(skimMarketBatch(raw.subarray(0, raw.byteLength - 1))).toBeNull();
    expect(decodeMarketBatch(raw.slice(0, raw.byteLength - 1).buffer)).toBeNull();
  });

  test("v3 이하 배치의 통합 호가 예상체결가는 전일 종가 0인 expected 항목으로도 낸다", () => {
    const withExpected = (venue: "combined" | "krx", price: number): EngineMarketData => ({
      type: "book",
      symbol: "005930",
      venue,
      state: { atMs: 10, asks: [], bids: [], totalAskQuantity: 0, totalBidQuantity: 0, expected: { price, quantity: 3 } },
    });
    const books = [withExpected("combined", 71_000), withExpected("krx", 71_000), withExpected("combined", 0)];
    const current = encodeMarketBatch(books);
    expect(decodeMarketBatch(current)).toEqual(books);
    const v3 = new Uint8Array(current.slice(0));
    v3[0] = 3;
    const derived = { type: "expected", symbol: "005930", state: { atMs: 10, price: 71_000, previousClose: 0 } };
    expect(decodeMarketBatch(v3.buffer)).toEqual([books[0], derived, books[1], books[2]]);
    expect(decodeMarketBatch(joinMarketItems(skimMarketBatch(v3)!))).toEqual([books[0], derived, books[1], books[2]]);
  });

  test("v3 호가 extractedRange 절단과 v2 구형 호가 디코드를 정확히 처리한다", () => {
    const ranged: EngineMarketData = {
      type: "book",
      symbol: "005930",
      venue: "krx",
      state: {
        atMs: 1_762_650_001_000,
        asks: [{ price: 71_100, quantity: 50 }],
        bids: [{ price: 71_000, quantity: 80 }],
        totalAskQuantity: 50,
        totalBidQuantity: 80,
        expected: { price: 71_050, quantity: 12 },
        extractedRange: { maxAsk: 72_000, minBid: 70_100 },
      },
    };
    const raw = new Uint8Array(encodeMarketBatch([ranged]));
    raw[0] = 3;
    const refs = skimMarketBatch(raw);
    expect(refs).not.toBeNull();
    expect(decodeMarketBatch(joinMarketItems(refs!))).toEqual([ranged]);
    for (let cut = 0; cut < raw.byteLength; cut += 1) {
      expect(skimMarketBatch(raw.subarray(0, cut))).toBeNull();
      expect(decodeMarketBatch(raw.slice(0, cut).buffer)).toBeNull();
    }

    const legacyBook: EngineMarketData = {
      type: "book",
      symbol: "005930",
      venue: "combined",
      state: { atMs: 10, asks: [{ price: 70_100, quantity: 5 }], bids: [], totalAskQuantity: 5, totalBidQuantity: 0, expected: null },
    };
    const v2Bytes = new Uint8Array(encodeMarketBatch([legacyBook]));
    v2Bytes[0] = 2;
    const v2Refs = skimMarketBatch(v2Bytes);
    expect(v2Refs).not.toBeNull();
    expect(decodeMarketBatch(joinMarketItems(v2Refs!))).toEqual([legacyBook]);
  });
});
