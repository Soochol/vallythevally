import { describe, expect, test } from "vitest";
import type { FeedFrame } from "../api/generated/contract/FeedFrame";
import fixture from "./frames.fixture.json";
import {
  BOOK_RANGE_FRAME_VERSION,
  FEED_FRAME_VERSION,
  FEED_HEADER_BYTES,
  FrameDecodeError,
  FrameEncodeError,
  MAX_BROKER_CODE_BYTES,
  MAX_BROKER_NAME_BYTES,
  MAX_BROKER_ROWS,
  MAX_PROGRAM_ROWS_PER_FRAME,
  MAX_VI_ROWS_PER_FRAME,
  MAX_WHALE_EVENTS_PER_FRAME,
  MAX_WHALE_SUMMARIES_PER_FRAME,
  MAX_WHALE_TIERS,
  WHALE_FRAME_VERSION,
  WHALE_ROW_BYTES,
  WHALE_SUMMARY_ROW_BYTES,
  decodeFeedFrame,
  encodeFeedFrame,
} from "./frame";

const cases = fixture as { name: string; hex: string; frame: FeedFrame }[];
const byName = (name: string) => cases.find((c) => c.name === name)!;

const unhex = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16));
const hex = (bytes: Uint8Array) => [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");

describe("허브 이진 프레임", () => {
  test.each(cases.map((c) => [c.name, c] as const))("%s는 Rust와 같은 바이트로 읽고 쓴다", (_, c) => {
    const bytes = unhex(c.hex);
    expect(decodeFeedFrame(bytes)).toEqual(c.frame);
    expect(hex(encodeFeedFrame(c.frame))).toBe(c.hex);
    for (let cut = 0; cut < bytes.length; cut++) {
      expect(() => decodeFeedFrame(bytes.subarray(0, cut))).toThrow(FrameDecodeError);
    }
    expect(() => decodeFeedFrame(Uint8Array.from([...bytes, 0]))).toThrow(FrameDecodeError);
  });

  test("ArrayBuffer 조각에서도 읽는다", () => {
    const bytes = unhex(cases[0]!.hex);
    const padded = new Uint8Array(bytes.length + 4);
    padded.set(bytes, 2);
    expect(decodeFeedFrame(padded.subarray(2, 2 + bytes.length))).toEqual(cases[0]!.frame);
  });

  test("잘리거나 꼬리가 남거나 모르는 값이면 거절한다", () => {
    const bytes = unhex(cases[0]!.hex);
    expect(() => decodeFeedFrame(bytes.subarray(0, bytes.length - 1))).toThrow(FrameDecodeError);
    expect(() => decodeFeedFrame(Uint8Array.from([...bytes, 0]))).toThrow(FrameDecodeError);
    for (const [at, value] of [[0, 1], [0, 4], [1, 3], [2, 11], [3, 3]] as const) {
      const bad = Uint8Array.from(bytes);
      bad[at] = value;
      expect(() => decodeFeedFrame(bad)).toThrow(FrameDecodeError);
    }
    const badTradeFlags = Uint8Array.from(bytes);
    badTradeFlags[FEED_HEADER_BYTES + 2 + 18] = 4;
    expect(() => decodeFeedFrame(badTradeFlags)).toThrow(FrameDecodeError);
  });

  test("구형 v2 체결 프레임은 체결강도와 동시간비 없이 읽는다", () => {
    const v2 = new Uint8Array(FEED_HEADER_BYTES + 2 + 18);
    const view = new DataView(v2.buffer);
    v2[0] = 2;
    v2[1] = 2;
    v2[2] = 1;
    v2[3] = 0;
    view.setUint32(4, 7, true);
    view.setBigUint64(8, 42n, true);
    view.setUint16(16, 1, true);
    view.setBigInt64(18, 1_795_000_000_123n, true);
    view.setUint32(26, 70_100, true);
    view.setUint32(30, 3, true);
    v2[34] = 1;
    v2[35] = 1;
    expect(decodeFeedFrame(v2)).toEqual({
      kind: "delta",
      venue: "combined",
      symbol: 7,
      sequence: 42,
      body: { channel: "trades", data: [{ atMs: 1_795_000_000_123, price: 70_100, quantity: 3, side: "buy", venue: "krx" }] },
    });
    expect(() => decodeFeedFrame(v2.subarray(0, v2.length - 1))).toThrow(FrameDecodeError);

    const v2Book = unhex(byName("book-snapshot-combined").hex);
    v2Book[0] = 2;
    expect(decodeFeedFrame(v2Book)).toEqual(byName("book-snapshot-combined").frame);

    const zeroFlags = unhex(byName("trades-delta-combined").hex);
    const view3 = new DataView(zeroFlags.buffer);
    zeroFlags[FEED_HEADER_BYTES + 2 + 18] = 0;
    view3.setUint32(FEED_HEADER_BYTES + 2 + 19, 99_999, true);
    view3.setUint32(FEED_HEADER_BYTES + 2 + 23, 88_888, true);
    const zeroDecoded = decodeFeedFrame(zeroFlags);
    expect(zeroDecoded.body.channel).toBe("trades");
    if (zeroDecoded.body.channel === "trades") {
      expect(zeroDecoded.body.data[0]!.strengthCenti).toBeUndefined();
      expect(zeroDecoded.body.data[0]!.sameTimeRatioCenti).toBeUndefined();
    }
  });

  test("호가 단 수가 10을 넘으면 거절한다", () => {
    const book = byName("book-snapshot-combined");
    const bad = unhex(book.hex);
    bad[40] = 11;
    expect(() => decodeFeedFrame(bad)).toThrow(FrameDecodeError);
  });

  test("새 채널의 잘못된 태그와 플래그를 거절한다", () => {
    const badIndex = unhex(byName("index-snapshot-combined").hex);
    badIndex[FEED_HEADER_BYTES + 12] = 2;
    expect(() => decodeFeedFrame(badIndex)).toThrow(FrameDecodeError);

    const badProgramPrice = unhex(byName("program-snapshot-combined").hex);
    badProgramPrice[FEED_HEADER_BYTES + 2 + 8] = 2;
    expect(() => decodeFeedFrame(badProgramPrice)).toThrow(FrameDecodeError);

    const brokersBytes = unhex(byName("brokers-snapshot-combined").hex);
    const badForeign = Uint8Array.from(brokersBytes);
    badForeign[badForeign.length - 18] = 2;
    expect(() => decodeFeedFrame(badForeign)).toThrow(FrameDecodeError);
    const badForeignChange = Uint8Array.from(brokersBytes);
    badForeignChange[badForeignChange.length - 9] = 2;
    expect(() => decodeFeedFrame(badForeignChange)).toThrow(FrameDecodeError);

    const viBytes = unhex(byName("vi-delta-combined").hex);
    for (const [offset, value] of [
      [FEED_HEADER_BYTES, 2],
      [FEED_HEADER_BYTES + 9, 0],
      [FEED_HEADER_BYTES + 9, 3],
      [FEED_HEADER_BYTES + 10, 2],
      [FEED_HEADER_BYTES + 11, 3],
      [FEED_HEADER_BYTES + 12, 0x10],
    ] as const) {
      const bad = Uint8Array.from(viBytes);
      bad[offset] = value;
      expect(() => decodeFeedFrame(bad)).toThrow(FrameDecodeError);
    }
  });

  test("새 채널의 상한과 잘못된 문자열을 읽기와 쓰기 모두에서 거절한다", () => {
    const badProgramCount = unhex(byName("program-snapshot-combined").hex);
    new DataView(badProgramCount.buffer).setUint16(FEED_HEADER_BYTES, MAX_PROGRAM_ROWS_PER_FRAME + 1, true);
    expect(() => decodeFeedFrame(badProgramCount)).toThrow(FrameDecodeError);

    const brokersBytes = unhex(byName("brokers-snapshot-combined").hex);
    for (const [offset, value] of [
      [FEED_HEADER_BYTES + 8, MAX_BROKER_ROWS + 1],
      [FEED_HEADER_BYTES + 9, MAX_BROKER_ROWS + 1],
      [FEED_HEADER_BYTES + 10, MAX_BROKER_CODE_BYTES + 1],
      [FEED_HEADER_BYTES + 11, 0x80],
      [FEED_HEADER_BYTES + 14, MAX_BROKER_NAME_BYTES + 1],
    ] as const) {
      const bad = Uint8Array.from(brokersBytes);
      bad[offset] = value;
      expect(() => decodeFeedFrame(bad)).toThrow(FrameDecodeError);
    }
    const badUtf8 = Uint8Array.from(brokersBytes);
    badUtf8[FEED_HEADER_BYTES + 15] = 0xff;
    badUtf8[FEED_HEADER_BYTES + 16] = 0xfe;
    expect(() => decodeFeedFrame(badUtf8)).toThrow(FrameDecodeError);

    const viBytes = unhex(byName("vi-delta-combined").hex);
    const badViCount = Uint8Array.from(viBytes);
    new DataView(badViCount.buffer).setUint16(FEED_HEADER_BYTES + 1, MAX_VI_ROWS_PER_FRAME + 1, true);
    expect(() => decodeFeedFrame(badViCount)).toThrow(FrameDecodeError);
    const badViCode = Uint8Array.from(viBytes);
    badViCode[FEED_HEADER_BYTES + 3] = 0xff;
    expect(() => decodeFeedFrame(badViCode)).toThrow(FrameDecodeError);

    const programRow = { atMs: 1, price: 100, sellQty: 1, sellAmountMw: 1, buyQty: 1, buyAmountMw: 1, netQty: 0, netQtyChange: 0, netAmountMw: 0, netAmountChangeMw: 0 };
    expect(() => encodeFeedFrame({ kind: "snapshot", venue: "combined", symbol: 1, sequence: 1, body: { channel: "program", data: Array.from({ length: MAX_PROGRAM_ROWS_PER_FRAME + 1 }, () => programRow) } })).toThrow(FrameEncodeError);

    const brokerRow = { code: "001", name: "미래에셋", cumulativeQty: 1, changeQty: -1 };
    expect(() => encodeFeedFrame({ kind: "snapshot", venue: "combined", symbol: 1, sequence: 1, body: { channel: "brokers", data: { atMs: 1, sells: Array.from({ length: MAX_BROKER_ROWS + 1 }, () => brokerRow), buys: [], foreignNet: null, foreignChange: null } } })).toThrow(FrameEncodeError);
    expect(() => encodeFeedFrame({ kind: "snapshot", venue: "combined", symbol: 1, sequence: 1, body: { channel: "brokers", data: { atMs: 1, sells: [{ ...brokerRow, code: "123456789" }], buys: [], foreignNet: null, foreignChange: null } } })).toThrow(FrameEncodeError);
    expect(() => encodeFeedFrame({ kind: "snapshot", venue: "combined", symbol: 1, sequence: 1, body: { channel: "brokers", data: { atMs: 1, sells: [{ ...brokerRow, code: "한글" }], buys: [], foreignNet: null, foreignChange: null } } })).toThrow(FrameEncodeError);
    expect(() => encodeFeedFrame({ kind: "snapshot", venue: "combined", symbol: 1, sequence: 1, body: { channel: "brokers", data: { atMs: 1, sells: [{ ...brokerRow, name: "a".repeat(MAX_BROKER_NAME_BYTES + 1) }], buys: [], foreignNet: null, foreignChange: null } } })).toThrow(FrameEncodeError);

    const viRow = { code: "005930", market: "krx" as const, active: true, direction: "up" as const, triggerPrice: 78500, base: 71000, triggeredAtMs: 1, releasedAtMs: null };
    expect(() => encodeFeedFrame({ kind: "snapshot", venue: "combined", symbol: 999, sequence: 1, body: { channel: "vi", data: { reset: true, rows: Array.from({ length: MAX_VI_ROWS_PER_FRAME + 1 }, () => viRow) } } })).toThrow(FrameEncodeError);
    for (const code of ["00593", "0059301", "한글"]) {
      expect(() => encodeFeedFrame({ kind: "snapshot", venue: "combined", symbol: 999, sequence: 1, body: { channel: "vi", data: { reset: true, rows: [{ ...viRow, code }] } } })).toThrow(FrameEncodeError);
    }

    const bomFrame = {
      kind: "snapshot" as const,
      venue: "combined" as const,
      symbol: 1,
      sequence: 1,
      body: {
        channel: "brokers" as const,
        data: {
          atMs: 1_764_460_800_000,
          sells: [{ code: "001", name: "\uFEFF키움증권", cumulativeQty: 10, changeQty: 1 }],
          buys: [],
          foreignNet: null,
          foreignChange: null,
        },
      },
    };
    expect(decodeFeedFrame(encodeFeedFrame(bomFrame))).toEqual(bomFrame);

    expect(() => encodeFeedFrame({ kind: "bogus" as never, venue: "combined", symbol: 1, sequence: 1, body: { channel: "after_hours", data: { atMs: 1, totalAsk: 0, totalBid: 0 } } })).toThrow(FrameEncodeError);
    expect(() => encodeFeedFrame({ kind: "snapshot", venue: "bogus" as never, symbol: 1, sequence: 1, body: { channel: "after_hours", data: { atMs: 1, totalAsk: 0, totalBid: 0 } } })).toThrow(FrameEncodeError);
    expect(() => encodeFeedFrame({ kind: "snapshot", venue: "combined", symbol: 1, sequence: 1, body: { channel: "trades", data: [{ atMs: 1, price: 1, quantity: 1, side: "bogus" as never, venue: "unknown" }] } })).toThrow(FrameEncodeError);
    expect(() => encodeFeedFrame({ kind: "snapshot", venue: "combined", symbol: 1, sequence: 1, body: { channel: "vi", data: { reset: true, rows: [{ ...viRow, market: "bogus" as never }] } } })).toThrow(FrameEncodeError);

    const whaleBytes = unhex(byName("whales-delta-combined").hex);
    for (const [offset, value] of [
      [FEED_HEADER_BYTES, 2],
      [FEED_HEADER_BYTES + 7 + 16, 0xff],
      [FEED_HEADER_BYTES + 7 + 22, 0],
      [FEED_HEADER_BYTES + 7 + 22, 3],
      [FEED_HEADER_BYTES + 7 + WHALE_ROW_BYTES + 2, 0xff],
    ] as const) {
      const bad = Uint8Array.from(whaleBytes);
      bad[offset] = value;
      expect(() => decodeFeedFrame(bad)).toThrow(FrameDecodeError);
    }
    const badWhaleEventsCount = Uint8Array.from(whaleBytes);
    new DataView(badWhaleEventsCount.buffer).setUint16(FEED_HEADER_BYTES + 5, MAX_WHALE_EVENTS_PER_FRAME + 1, true);
    expect(() => decodeFeedFrame(badWhaleEventsCount)).toThrow(FrameDecodeError);
    const badWhaleSummariesCount = Uint8Array.from(whaleBytes);
    new DataView(badWhaleSummariesCount.buffer).setUint16(FEED_HEADER_BYTES + 7 + WHALE_ROW_BYTES, MAX_WHALE_SUMMARIES_PER_FRAME + 1, true);
    expect(() => decodeFeedFrame(badWhaleSummariesCount)).toThrow(FrameDecodeError);

    const whaleRow = { id: 1, at: 1795000010, code: "005930", side: "buy" as const, price: 71500, quantity: 3000, amountWon: 214500000 };
    const whaleSummary = { code: "005930", buyCount: 1, sellCount: 0, buyWon: 214500000, sellWon: 0, maxBuyWon: 214500000, maxSellWon: 0, lastPrice: 71500, lastAt: 1795000010, tiers: [] };
    expect(() => encodeFeedFrame({ kind: "snapshot", venue: "combined", symbol: 1000, sequence: 1, body: { channel: "whales", data: { reset: true, watchedCount: 1, events: Array.from({ length: MAX_WHALE_EVENTS_PER_FRAME + 1 }, () => whaleRow), summaries: [] } } })).toThrow(FrameEncodeError);
    expect(() => encodeFeedFrame({ kind: "snapshot", venue: "combined", symbol: 1000, sequence: 1, body: { channel: "whales", data: { reset: true, watchedCount: 1, events: [], summaries: Array.from({ length: MAX_WHALE_SUMMARIES_PER_FRAME + 1 }, () => whaleSummary) } } })).toThrow(FrameEncodeError);
    for (const code of ["00593", "0059301", "한글"]) {
      expect(() => encodeFeedFrame({ kind: "snapshot", venue: "combined", symbol: 1000, sequence: 1, body: { channel: "whales", data: { reset: true, watchedCount: 1, events: [{ ...whaleRow, code }], summaries: [] } } })).toThrow(FrameEncodeError);
      expect(() => encodeFeedFrame({ kind: "snapshot", venue: "combined", symbol: 1000, sequence: 1, body: { channel: "whales", data: { reset: true, watchedCount: 1, events: [], summaries: [{ ...whaleSummary, code }] } } })).toThrow(FrameEncodeError);
    }
    expect(() => encodeFeedFrame({ kind: "snapshot", venue: "combined", symbol: 1000, sequence: 1, body: { channel: "whales", data: { reset: true, watchedCount: 1, events: [{ ...whaleRow, side: "bogus" as never }], summaries: [] } } })).toThrow(FrameEncodeError);
  });

  test("고래 프레임만 새 형식을 쓰고 직전 형식은 금액 단계 없이 읽는다", () => {
    const legacy = decodeFeedFrame(unhex("03020a00e80300005b00000000000000005a0a000001000300000000000000d486fd6a0000000030303539333002e8160100d00700000000000080f482080000000001003030353933300100000001000000a002c90c0000000080f4820800000000a002c90c0000000080f4820800000000e8160100d486fd6a00000000"));
    const current = byName("whales-delta-combined").frame;
    if (legacy.body.channel !== "whales" || current.body.channel !== "whales") throw new Error("고래 프레임이 아니다");
    expect(legacy.body.data).toEqual({ ...current.body.data, summaries: current.body.data.summaries.map((row) => ({ ...row, tiers: [] })) });
    expect(encodeFeedFrame(legacy)[0]).toBe(WHALE_FRAME_VERSION);

    const trades = unhex(byName("trades-delta-combined").hex);
    expect(trades[0]).toBe(3);
    trades[0] = WHALE_FRAME_VERSION;
    expect(() => decodeFeedFrame(trades)).toThrow(FrameDecodeError);
  });

  test("고래 금액 단계 수가 상한을 넘으면 읽지도 쓰지도 않는다", () => {
    const c = byName("whales-delta-combined");
    const bytes = unhex(c.hex);
    bytes[FEED_HEADER_BYTES + 7 + WHALE_ROW_BYTES + 2 + WHALE_SUMMARY_ROW_BYTES - 1] = MAX_WHALE_TIERS + 1;
    expect(() => decodeFeedFrame(bytes)).toThrow(FrameDecodeError);
    const { body } = c.frame;
    if (body.channel !== "whales") throw new Error("고래 프레임이 아니다");
    const [row] = body.data.summaries;
    const tiers = Array.from({ length: MAX_WHALE_TIERS + 1 }, () => row!.tiers[0]!);
    expect(() => encodeFeedFrame({ ...c.frame, body: { channel: "whales", data: { ...body.data, summaries: [{ ...row!, tiers }] } } })).toThrow(FrameEncodeError);
  });

  test("v5 호가 프레임은 extractedRange(양쪽·상한·하한)를 왕복하고 모든 절단·잘못된 플래그·타 채널 사용을 거절한다", () => {
    const base = byName("book-snapshot-combined").frame;
    if (base.body.channel !== "book") throw new Error("호가 프레임이 아니다");

    const plainBytes = encodeFeedFrame(base);
    expect(plainBytes[0]).toBe(FEED_FRAME_VERSION);
    expect(encodeFeedFrame({ ...base, body: { channel: "book", data: { ...base.body.data, extractedRange: {} } } })).toEqual(plainBytes);

    for (const extractedRange of [{ maxAsk: 72_000, minBid: 70_100 }, { maxAsk: 72_000 }, { minBid: 70_100 }] as const) {
      const frame: FeedFrame = {
        ...base,
        venue: "krx",
        body: { channel: "book", data: { ...base.body.data, extractedRange } },
      };
      const bytes = encodeFeedFrame(frame);
      expect(bytes[0]).toBe(BOOK_RANGE_FRAME_VERSION);
      expect(decodeFeedFrame(bytes)).toEqual(frame);
      for (let cut = 0; cut < bytes.length; cut++) {
        expect(() => decodeFeedFrame(bytes.subarray(0, cut))).toThrow(FrameDecodeError);
      }
      expect(() => decodeFeedFrame(Uint8Array.from([...bytes, 0]))).toThrow(FrameDecodeError);
    }

    const bothBytes = encodeFeedFrame({
      ...base,
      body: { channel: "book", data: { ...base.body.data, extractedRange: { maxAsk: 72_000, minBid: 70_100 } } },
    });
    const flagsOffset = bothBytes.length - 9;
    for (const badFlags of [0x04, 0x08, 0xff]) {
      const bad = Uint8Array.from(bothBytes);
      bad[flagsOffset] = badFlags;
      expect(() => decodeFeedFrame(bad)).toThrow(FrameDecodeError);
    }

    const zeroFlags = Uint8Array.from([...plainBytes, 0]);
    zeroFlags[0] = BOOK_RANGE_FRAME_VERSION;
    expect(decodeFeedFrame(zeroFlags)).toEqual(base);

    for (const name of ["trades-delta-combined", "whales-delta-combined", "quote-snapshot-combined"] as const) {
      const other = unhex(byName(name).hex);
      other[0] = BOOK_RANGE_FRAME_VERSION;
      expect(() => decodeFeedFrame(other)).toThrow(FrameDecodeError);
    }
  });
});
