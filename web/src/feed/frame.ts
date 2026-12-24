import type { BookLevel } from "../api/generated/contract/BookLevel";
import type { BookRange } from "../api/generated/contract/BookRange";
import type { BookState } from "../api/generated/contract/BookState";
import type { BrokerRow } from "../api/generated/contract/BrokerRow";
import type { FeedBody } from "../api/generated/contract/FeedBody";
import type { FeedChannel } from "../api/generated/contract/FeedChannel";
import type { FeedFrame } from "../api/generated/contract/FeedFrame";
import type { FeedVenue } from "../api/generated/contract/FeedVenue";
import type { FrameKind } from "../api/generated/contract/FrameKind";
import type { MinuteBar } from "../api/generated/contract/MinuteBar";
import type { PrintVenue } from "../api/generated/contract/PrintVenue";
import type { ProgramRow } from "../api/generated/contract/ProgramRow";
import type { TradeSide } from "../api/generated/contract/TradeSide";
import type { ViDirection } from "../api/generated/contract/ViDirection";
import type { ViMarket } from "../api/generated/contract/ViMarket";
import type { ViRow } from "../api/generated/contract/ViRow";
import type { WhaleRow } from "../api/generated/contract/WhaleRow";
import type { WhaleSide } from "../api/generated/contract/WhaleSide";
import type { WhaleSummaryRow } from "../api/generated/contract/WhaleSummaryRow";
import type { WhaleTierRow } from "../api/generated/contract/WhaleTierRow";

export const FEED_FRAME_VERSION = 3;
const LEGACY_FEED_FRAME_VERSION = 2;
export const WHALE_FRAME_VERSION = 4;
export const BOOK_RANGE_FRAME_VERSION = 5;
export const FEED_HEADER_BYTES = 16;
export const MAX_BOOK_LEVELS = 10;
export const MAX_TRADES_PER_FRAME = 4096;
export const MAX_MINUTE_BARS = 60;
export const MINUTE_MS = 60_000;
export const MAX_PROGRAM_ROWS_PER_FRAME = 4096;
export const MAX_BROKER_ROWS = 10;
export const MAX_BROKER_CODE_BYTES = 8;
export const MAX_BROKER_NAME_BYTES = 48;
export const MAX_VI_ROWS_PER_FRAME = 4096;
export const VI_CODE_BYTES = 6;
export const VI_STREAM_SYMBOL = "VI:ALL";
export const MAX_WHALE_EVENTS_PER_FRAME = 4096;
export const MAX_WHALE_SUMMARIES_PER_FRAME = 4096;
export const WHALE_CODE_BYTES = 6;
export const WHALE_ROW_BYTES = 43;
const LEGACY_WHALE_SUMMARY_ROW_BYTES = 58;
export const WHALE_SUMMARY_ROW_BYTES = LEGACY_WHALE_SUMMARY_ROW_BYTES + 1;
export const MAX_WHALE_TIERS = 8;
export const WHALE_TIER_BYTES = 36;
export const WHALE_STREAM_SYMBOL = "WHALE:ALL";

const TRADE_PRINT_BYTES = 27;
const LEGACY_TRADE_PRINT_BYTES = 18;
const TRADE_FLAG_STRENGTH = 1 << 0;
const TRADE_FLAG_SAME_TIME_RATIO = 1 << 1;
const TRADE_FLAGS_MASK = 0x03;
const EXPECTED_FILL_BYTES = 13;
const MINUTE_BAR_BYTES = 32;
const BOOK_LEVEL_BYTES = 12;
const QUOTE_BODY_BYTES = 44;
const INDEX_BODY_BYTES = 25;
const PROGRAM_ROW_BYTES = 77;
const BROKER_TRAILER_BYTES = 18;
const AFTER_HOURS_BODY_BYTES = 24;
const EXPECTED_PRICE_BODY_BYTES = 16;
const VI_ROW_BYTES = 34;

const VI_FLAG_TRIGGER_PRICE = 1 << 0;
const VI_FLAG_BASE = 1 << 1;
const VI_FLAG_TRIGGERED_AT_MS = 1 << 2;
const VI_FLAG_RELEASED_AT_MS = 1 << 3;
const VI_FLAGS_MASK = 0x0f;

const BOOK_RANGE_FLAG_MAX_ASK = 1 << 0;
const BOOK_RANGE_FLAG_MIN_BID = 1 << 1;
const BOOK_RANGE_FLAGS_MASK = 0x03;

function bookRangeFlags(book: BookState): number {
  const range = book.extractedRange;
  if (range === undefined) return 0;
  return (range.maxAsk !== undefined ? BOOK_RANGE_FLAG_MAX_ASK : 0) | (range.minBid !== undefined ? BOOK_RANGE_FLAG_MIN_BID : 0);
}

const KINDS: readonly FrameKind[] = ["snapshot", "delta"];
const CHANNELS: readonly FeedChannel[] = ["trades", "book", "quote", "bars", "index", "program", "brokers", "after_hours", "vi", "whales", "expected"];
const VENUES: readonly FeedVenue[] = ["combined", "krx", "nxt"];
const SIDES: readonly TradeSide[] = ["unknown", "buy", "sell"];
const PRINT_VENUES: readonly PrintVenue[] = ["unknown", "krx", "nxt"];
const VI_MARKETS: readonly ViMarket[] = ["krx", "nxt"];
const VI_DIRECTIONS: readonly (ViDirection | null)[] = [null, "up", "down"];
const WHALE_SIDES: readonly WhaleSide[] = ["buy", "sell"];

const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const UTF8_ENCODER = new TextEncoder();

export class FrameDecodeError extends Error {}
export class UnknownFrameVersionError extends FrameDecodeError {}
export class FrameEncodeError extends Error {}

function tag<T>(table: readonly T[], value: number, offset: number, field: string): T {
  const found = table[value - offset];
  if (found === undefined) throw new FrameDecodeError(`${field} 값 ${value}을 모른다`);
  return found;
}

function tagIndex<T>(table: readonly T[], value: T, offset: number, field: string): number {
  const index = table.indexOf(value);
  if (index < 0) throw new FrameEncodeError(`${field} 값 ${String(value)}을 모른다`);
  return index + offset;
}

function isAsciiBytes(bytes: Uint8Array): boolean {
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i]! >= 0x80) return false;
  }
  return true;
}

function decodeAscii(bytes: Uint8Array, field: string): string {
  if (!isAsciiBytes(bytes)) throw new FrameDecodeError(`${field}의 글자 형식이 틀렸다`);
  return UTF8_DECODER.decode(bytes);
}

function decodeUtf8(bytes: Uint8Array, field: string): string {
  try {
    return UTF8_DECODER.decode(bytes);
  } catch {
    throw new FrameDecodeError(`${field}의 글자 형식이 틀렸다`);
  }
}

class Reader {
  private at = 0;
  constructor(private readonly view: DataView) {}

  private take(bytes: number): number {
    if (this.at + bytes > this.view.byteLength) throw new FrameDecodeError("프레임이 잘렸다");
    const start = this.at;
    this.at += bytes;
    return start;
  }

  remaining(): number {
    return this.view.byteLength - this.at;
  }

  u8(): number {
    return this.view.getUint8(this.take(1));
  }

  bool(field: string): boolean {
    const value = this.u8();
    if (value > 1) throw new FrameDecodeError(`${field} 값 ${value}을 모른다`);
    return value === 1;
  }

  u16(): number {
    return this.view.getUint16(this.take(2), true);
  }

  u32(): number {
    return this.view.getUint32(this.take(4), true);
  }

  i32(): number {
    return this.view.getInt32(this.take(4), true);
  }

  u64(): number {
    return Number(this.view.getBigUint64(this.take(8), true));
  }

  i64(): number {
    return Number(this.view.getBigInt64(this.take(8), true));
  }

  bytes(count: number): Uint8Array {
    const start = this.take(count);
    return new Uint8Array(this.view.buffer, this.view.byteOffset + start, count);
  }
}

function readLevels(r: Reader, count: number): BookLevel[] {
  const levels: BookLevel[] = [];
  for (let i = 0; i < count; i++) levels.push({ price: r.u32(), quantity: r.u64() });
  return levels;
}

function readBrokerRows(r: Reader, count: number): BrokerRow[] {
  const rows: BrokerRow[] = [];
  for (let i = 0; i < count; i++) {
    const codeLen = r.u8();
    if (codeLen > MAX_BROKER_CODE_BYTES) throw new FrameDecodeError(`brokerCode 길이 ${codeLen}은 상한을 넘는다`);
    const code = decodeAscii(r.bytes(codeLen), "brokerCode");
    const nameLen = r.u8();
    if (nameLen > MAX_BROKER_NAME_BYTES) throw new FrameDecodeError(`brokerName 길이 ${nameLen}은 상한을 넘는다`);
    const name = decodeUtf8(r.bytes(nameLen), "brokerName");
    rows.push({ code, name, cumulativeQty: r.u64(), changeQty: r.i64() });
  }
  return rows;
}

function readWhaleTiers(r: Reader): WhaleTierRow[] {
  const count = r.u8();
  if (count > MAX_WHALE_TIERS) throw new FrameDecodeError(`고래 금액 단계 ${count}개는 상한을 넘는다`);
  if (r.remaining() < count * WHALE_TIER_BYTES) throw new FrameDecodeError("프레임이 잘렸다");
  const tiers: WhaleTierRow[] = [];
  for (let i = 0; i < count; i++) {
    const minWon = r.u32();
    const buyCount = r.u32();
    const sellCount = r.u32();
    const buyWon = r.i64();
    const sellWon = r.i64();
    const lastAt = r.i64();
    tiers.push({ minWon, buyCount, sellCount, buyWon, sellWon, lastAt });
  }
  return tiers;
}

function readBody(r: Reader, channel: FeedChannel, version: number): FeedBody {
  switch (channel) {
    case "trades": {
      const count = r.u16();
      if (count > MAX_TRADES_PER_FRAME) throw new FrameDecodeError(`체결 ${count}건은 상한을 넘는다`);
      const printBytes = version === LEGACY_FEED_FRAME_VERSION ? LEGACY_TRADE_PRINT_BYTES : TRADE_PRINT_BYTES;
      if (r.remaining() < count * printBytes) throw new FrameDecodeError("프레임이 잘렸다");
      const data = [];
      for (let i = 0; i < count; i++) {
        const atMs = r.i64();
        const price = r.u32();
        const quantity = r.u32();
        const side = tag(SIDES, r.u8(), 0, "side");
        const venue = tag(PRINT_VENUES, r.u8(), 0, "printVenue");
        if (version === LEGACY_FEED_FRAME_VERSION) {
          data.push({ atMs, price, quantity, side, venue });
          continue;
        }
        const flags = r.u8();
        if ((flags & ~TRADE_FLAGS_MASK) !== 0) throw new FrameDecodeError(`tradeFlags 값 ${flags}을 모른다`);
        const strengthCenti = r.u32();
        const sameTimeRatioCenti = r.u32();
        data.push({
          atMs,
          price,
          quantity,
          side,
          venue,
          ...((flags & TRADE_FLAG_STRENGTH) !== 0 ? { strengthCenti } : {}),
          ...((flags & TRADE_FLAG_SAME_TIME_RATIO) !== 0 ? { sameTimeRatioCenti } : {}),
        });
      }
      return { channel, data };
    }
    case "book": {
      const atMs = r.i64();
      const totalAskQuantity = r.u64();
      const totalBidQuantity = r.u64();
      const askCount = r.u8();
      const bidCount = r.u8();
      if (askCount > MAX_BOOK_LEVELS || bidCount > MAX_BOOK_LEVELS) throw new FrameDecodeError("호가 단 수가 상한을 넘는다");
      const asks = readLevels(r, askCount);
      const bids = readLevels(r, bidCount);
      const hasExpected = r.bool("expected");
      const expected = { price: r.u32(), quantity: r.u64() };
      let extractedRange: BookRange | undefined;
      if (version === BOOK_RANGE_FRAME_VERSION) {
        const flags = r.u8();
        if ((flags & ~BOOK_RANGE_FLAGS_MASK) !== 0) throw new FrameDecodeError(`bookRangeFlags 값 ${flags}을 모른다`);
        const maxAsk = (flags & BOOK_RANGE_FLAG_MAX_ASK) !== 0 ? r.u32() : undefined;
        const minBid = (flags & BOOK_RANGE_FLAG_MIN_BID) !== 0 ? r.u32() : undefined;
        if (flags !== 0) {
          extractedRange = {
            ...(maxAsk !== undefined ? { maxAsk } : {}),
            ...(minBid !== undefined ? { minBid } : {}),
          };
        }
      }
      return {
        channel,
        data: {
          atMs,
          asks,
          bids,
          totalAskQuantity,
          totalBidQuantity,
          expected: hasExpected ? expected : null,
          ...(extractedRange !== undefined ? { extractedRange } : {}),
        },
      };
    }
    case "bars": {
      const coveredFromMs = r.i64();
      const count = r.u8();
      if (count > MAX_MINUTE_BARS) throw new FrameDecodeError(`분봉 ${count}개는 상한을 넘는다`);
      const bars: MinuteBar[] = [];
      for (let i = 0; i < count; i++) bars.push({ startMs: r.i64(), open: r.u32(), high: r.u32(), low: r.u32(), close: r.u32(), volume: r.u64() });
      return { channel, data: { coveredFromMs, bars } };
    }
    case "quote":
      return { channel, data: { atMs: r.i64(), price: r.u32(), previousClose: r.u32(), open: r.u32(), high: r.u32(), low: r.u32(), volume: r.u64(), tradedWon: r.u64() } };
    case "index": {
      const atMs = r.i64();
      const levelCenti = r.u32();
      const hasChange = r.bool("changeCenti");
      const changeCenti = r.i32();
      const cumulativeVolume = r.u64();
      return { channel, data: { atMs, levelCenti, changeCenti: hasChange ? changeCenti : null, cumulativeVolume } };
    }
    case "program": {
      const count = r.u16();
      if (count > MAX_PROGRAM_ROWS_PER_FRAME) throw new FrameDecodeError(`프로그램 ${count}건은 상한을 넘는다`);
      if (r.remaining() < count * PROGRAM_ROW_BYTES) throw new FrameDecodeError("프레임이 잘렸다");
      const data: ProgramRow[] = [];
      for (let i = 0; i < count; i++) {
        const atMs = r.i64();
        const hasPrice = r.bool("price");
        const price = r.u32();
        data.push({
          atMs,
          price: hasPrice ? price : null,
          sellQty: r.u64(),
          sellAmountMw: r.u64(),
          buyQty: r.u64(),
          buyAmountMw: r.u64(),
          netQty: r.i64(),
          netQtyChange: r.i64(),
          netAmountMw: r.i64(),
          netAmountChangeMw: r.i64(),
        });
      }
      return { channel, data };
    }
    case "brokers": {
      const atMs = r.i64();
      const sellCount = r.u8();
      const buyCount = r.u8();
      if (sellCount > MAX_BROKER_ROWS || buyCount > MAX_BROKER_ROWS) throw new FrameDecodeError("거래원 수가 상한을 넘는다");
      const sells = readBrokerRows(r, sellCount);
      const buys = readBrokerRows(r, buyCount);
      const hasForeign = r.bool("foreignNet");
      const foreignNet = r.i64();
      const hasForeignChange = r.bool("foreignChange");
      const foreignChange = r.i64();
      return {
        channel,
        data: {
          atMs,
          sells,
          buys,
          foreignNet: hasForeign ? foreignNet : null,
          foreignChange: hasForeignChange ? foreignChange : null,
        },
      };
    }
    case "after_hours":
      return { channel, data: { atMs: r.i64(), totalAsk: r.u64(), totalBid: r.u64() } };
    case "expected":
      return { channel, data: { atMs: r.i64(), price: r.u32(), previousClose: r.u32() } };
    case "vi": {
      const reset = r.bool("reset");
      const count = r.u16();
      if (count > MAX_VI_ROWS_PER_FRAME) throw new FrameDecodeError(`VI ${count}건은 상한을 넘는다`);
      if (r.remaining() < count * VI_ROW_BYTES) throw new FrameDecodeError("프레임이 잘렸다");
      const rows: ViRow[] = [];
      for (let i = 0; i < count; i++) {
        const code = decodeAscii(r.bytes(VI_CODE_BYTES), "viCode");
        const market = tag(VI_MARKETS, r.u8(), 1, "viMarket");
        const active = r.bool("active");
        const direction = tag(VI_DIRECTIONS, r.u8(), 0, "viDirection");
        const flags = r.u8();
        if ((flags & ~VI_FLAGS_MASK) !== 0) throw new FrameDecodeError(`viFlags 값 ${flags}을 모른다`);
        const triggerPrice = r.u32();
        const base = r.u32();
        const triggeredAtMs = r.i64();
        const releasedAtMs = r.i64();
        rows.push({
          code,
          market,
          active,
          direction,
          triggerPrice: (flags & VI_FLAG_TRIGGER_PRICE) !== 0 ? triggerPrice : null,
          base: (flags & VI_FLAG_BASE) !== 0 ? base : null,
          triggeredAtMs: (flags & VI_FLAG_TRIGGERED_AT_MS) !== 0 ? triggeredAtMs : null,
          releasedAtMs: (flags & VI_FLAG_RELEASED_AT_MS) !== 0 ? releasedAtMs : null,
        });
      }
      return { channel, data: { reset, rows } };
    }
    case "whales": {
      const reset = r.bool("reset");
      const watchedCount = r.u32();
      const eventCount = r.u16();
      if (eventCount > MAX_WHALE_EVENTS_PER_FRAME) throw new FrameDecodeError(`고래 이벤트 ${eventCount}건은 상한을 넘는다`);
      if (r.remaining() < eventCount * WHALE_ROW_BYTES + 2) throw new FrameDecodeError("프레임이 잘렸다");
      const events: WhaleRow[] = [];
      for (let i = 0; i < eventCount; i++) {
        const id = r.u64();
        const at = r.i64();
        const code = decodeAscii(r.bytes(WHALE_CODE_BYTES), "whaleCode");
        const side = tag(WHALE_SIDES, r.u8(), 1, "whaleSide");
        const price = r.u32();
        const quantity = r.u64();
        const amountWon = r.i64();
        events.push({ id, at, code, side, price, quantity, amountWon });
      }
      const summaryCount = r.u16();
      if (summaryCount > MAX_WHALE_SUMMARIES_PER_FRAME) throw new FrameDecodeError(`고래 요약 ${summaryCount}건은 상한을 넘는다`);
      const tiered = version === WHALE_FRAME_VERSION;
      const summaryBytes = tiered ? WHALE_SUMMARY_ROW_BYTES : LEGACY_WHALE_SUMMARY_ROW_BYTES;
      if (r.remaining() < summaryCount * summaryBytes) throw new FrameDecodeError("프레임이 잘렸다");
      const summaries: WhaleSummaryRow[] = [];
      for (let i = 0; i < summaryCount; i++) {
        const code = decodeAscii(r.bytes(WHALE_CODE_BYTES), "whaleCode");
        const buyCount = r.u32();
        const sellCount = r.u32();
        const buyWon = r.i64();
        const sellWon = r.i64();
        const maxBuyWon = r.i64();
        const maxSellWon = r.i64();
        const lastPrice = r.u32();
        const lastAt = r.i64();
        const tiers = tiered ? readWhaleTiers(r) : [];
        summaries.push({ code, buyCount, sellCount, buyWon, sellWon, maxBuyWon, maxSellWon, lastPrice, lastAt, tiers });
      }
      return { channel, data: { reset, watchedCount, events, summaries } };
    }
    default: {
      const exhaustive: never = channel;
      return exhaustive;
    }
  }
}

export function decodeFeedFrame(bytes: ArrayBuffer | ArrayBufferView): FeedFrame {
  const view = bytes instanceof ArrayBuffer ? new DataView(bytes) : new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const r = new Reader(view);
  const version = r.u8();
  if (version !== FEED_FRAME_VERSION && version !== LEGACY_FEED_FRAME_VERSION && version !== WHALE_FRAME_VERSION && version !== BOOK_RANGE_FRAME_VERSION) throw new UnknownFrameVersionError(`프레임 형식 ${version}을 모른다`);
  const kind = tag(KINDS, r.u8(), 1, "kind");
  const channel = tag(CHANNELS, r.u8(), 1, "channel");
  if (version === WHALE_FRAME_VERSION && channel !== "whales") throw new FrameDecodeError(`${channel} 채널은 프레임 형식 ${version}을 쓰지 않는다`);
  if (version === BOOK_RANGE_FRAME_VERSION && channel !== "book") throw new FrameDecodeError(`${channel} 채널은 프레임 형식 ${version}을 쓰지 않는다`);
  const venue = tag(VENUES, r.u8(), 0, "venue");
  const symbol = r.u32();
  const sequence = r.u64();
  const body = readBody(r, channel, version);
  if (r.remaining() !== 0) throw new FrameDecodeError(`프레임 끝에 ${r.remaining()}바이트가 남았다`);
  return { kind, venue, symbol, sequence, body };
}

type EncodedBrokerRow = {
  readonly code: Uint8Array;
  readonly name: Uint8Array;
  readonly cumulativeQty: number;
  readonly changeQty: number;
};

type EncodedViRow = {
  readonly code: Uint8Array;
  readonly row: ViRow;
};

type EncodedWhaleRow = {
  readonly code: Uint8Array;
  readonly row: WhaleRow;
};

type EncodedWhaleSummaryRow = {
  readonly code: Uint8Array;
  readonly row: WhaleSummaryRow;
};

class Writer {
  private at = 0;
  private readonly view: DataView;

  constructor(private readonly out: Uint8Array) {
    this.view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  }

  u8(v: number): void {
    this.view.setUint8(this.at, v);
    this.at += 1;
  }

  u16(v: number): void {
    this.view.setUint16(this.at, v, true);
    this.at += 2;
  }

  u32(v: number): void {
    this.view.setUint32(this.at, v, true);
    this.at += 4;
  }

  i32(v: number): void {
    this.view.setInt32(this.at, v, true);
    this.at += 4;
  }

  u64(v: number): void {
    this.view.setBigUint64(this.at, BigInt(v), true);
    this.at += 8;
  }

  i64(v: number): void {
    this.view.setBigInt64(this.at, BigInt(v), true);
    this.at += 8;
  }

  bytes(v: Uint8Array): void {
    this.out.set(v, this.at);
    this.at += v.length;
  }
}

function encodeBrokerRows(rows: readonly BrokerRow[], field: string): EncodedBrokerRow[] {
  if (rows.length > MAX_BROKER_ROWS) throw new FrameEncodeError(`${field}가 상한 ${MAX_BROKER_ROWS}개를 넘는다`);
  return rows.map((row) => {
    const code = UTF8_ENCODER.encode(row.code);
    if (code.length > MAX_BROKER_CODE_BYTES) throw new FrameEncodeError(`brokerCode 길이 ${code.length}은 상한을 넘는다`);
    if (!isAsciiBytes(code)) throw new FrameEncodeError("brokerCode의 글자 형식이 틀렸다");
    const name = UTF8_ENCODER.encode(row.name);
    if (name.length > MAX_BROKER_NAME_BYTES) throw new FrameEncodeError(`brokerName 길이 ${name.length}은 상한을 넘는다`);
    return { code, name, cumulativeQty: row.cumulativeQty, changeQty: row.changeQty };
  });
}

function encodeViRows(rows: readonly ViRow[]): EncodedViRow[] {
  if (rows.length > MAX_VI_ROWS_PER_FRAME) throw new FrameEncodeError(`vi가 상한 ${MAX_VI_ROWS_PER_FRAME}개를 넘는다`);
  return rows.map((row) => {
    const code = UTF8_ENCODER.encode(row.code);
    if (code.length !== VI_CODE_BYTES || !isAsciiBytes(code)) throw new FrameEncodeError("viCode의 글자 형식이 틀렸다");
    return { code, row };
  });
}

function encodeWhaleCode(code: string): Uint8Array {
  const bytes = UTF8_ENCODER.encode(code);
  if (bytes.length !== WHALE_CODE_BYTES || !isAsciiBytes(bytes)) throw new FrameEncodeError("whaleCode의 글자 형식이 틀렸다");
  return bytes;
}

function encodeWhaleRows(rows: readonly WhaleRow[]): EncodedWhaleRow[] {
  if (rows.length > MAX_WHALE_EVENTS_PER_FRAME) throw new FrameEncodeError(`whaleEvents가 상한 ${MAX_WHALE_EVENTS_PER_FRAME}개를 넘는다`);
  return rows.map((row) => ({ code: encodeWhaleCode(row.code), row }));
}

function encodeWhaleSummaries(rows: readonly WhaleSummaryRow[]): EncodedWhaleSummaryRow[] {
  if (rows.length > MAX_WHALE_SUMMARIES_PER_FRAME) throw new FrameEncodeError(`whaleSummaries가 상한 ${MAX_WHALE_SUMMARIES_PER_FRAME}개를 넘는다`);
  if (rows.some((row) => row.tiers.length > MAX_WHALE_TIERS)) throw new FrameEncodeError(`whaleTiers가 상한 ${MAX_WHALE_TIERS}개를 넘는다`);
  return rows.map((row) => ({ code: encodeWhaleCode(row.code), row }));
}

function prepareBody(body: FeedBody): { readonly size: number; readonly write: (w: Writer) => void } {
  switch (body.channel) {
    case "trades": {
      const prints = body.data;
      if (prints.length > MAX_TRADES_PER_FRAME) throw new FrameEncodeError(`trades가 상한 ${MAX_TRADES_PER_FRAME}개를 넘는다`);
      return {
        size: 2 + prints.length * TRADE_PRINT_BYTES,
        write: (w) => {
          w.u16(prints.length);
          for (const print of prints) {
            const flags = (print.strengthCenti !== undefined ? TRADE_FLAG_STRENGTH : 0) | (print.sameTimeRatioCenti !== undefined ? TRADE_FLAG_SAME_TIME_RATIO : 0);
            w.i64(print.atMs);
            w.u32(print.price);
            w.u32(print.quantity);
            w.u8(tagIndex(SIDES, print.side, 0, "side"));
            w.u8(tagIndex(PRINT_VENUES, print.venue, 0, "printVenue"));
            w.u8(flags);
            w.u32(print.strengthCenti ?? 0);
            w.u32(print.sameTimeRatioCenti ?? 0);
          }
        },
      };
    }
    case "book": {
      const book = body.data;
      if (book.asks.length > MAX_BOOK_LEVELS || book.bids.length > MAX_BOOK_LEVELS) throw new FrameEncodeError(`호가 단 수가 상한 ${MAX_BOOK_LEVELS}개를 넘는다`);
      const rangeFlags = bookRangeFlags(book);
      const rangeBytes =
        rangeFlags === 0
          ? 0
          : 1 + ((rangeFlags & BOOK_RANGE_FLAG_MAX_ASK) !== 0 ? 4 : 0) + ((rangeFlags & BOOK_RANGE_FLAG_MIN_BID) !== 0 ? 4 : 0);
      return {
        size: 26 + (book.asks.length + book.bids.length) * BOOK_LEVEL_BYTES + EXPECTED_FILL_BYTES + rangeBytes,
        write: (w) => {
          w.i64(book.atMs);
          w.u64(book.totalAskQuantity);
          w.u64(book.totalBidQuantity);
          w.u8(book.asks.length);
          w.u8(book.bids.length);
          for (const level of [...book.asks, ...book.bids]) {
            w.u32(level.price);
            w.u64(level.quantity);
          }
          w.u8(book.expected ? 1 : 0);
          w.u32(book.expected?.price ?? 0);
          w.u64(book.expected?.quantity ?? 0);
          const range = book.extractedRange;
          if (rangeFlags !== 0 && range !== undefined) {
            w.u8(rangeFlags);
            if (range.maxAsk !== undefined) w.u32(range.maxAsk);
            if (range.minBid !== undefined) w.u32(range.minBid);
          }
        },
      };
    }
    case "bars": {
      const bars = body.data;
      if (bars.bars.length > MAX_MINUTE_BARS) throw new FrameEncodeError(`bars가 상한 ${MAX_MINUTE_BARS}개를 넘는다`);
      return {
        size: 9 + bars.bars.length * MINUTE_BAR_BYTES,
        write: (w) => {
          w.i64(bars.coveredFromMs);
          w.u8(bars.bars.length);
          for (const bar of bars.bars) {
            w.i64(bar.startMs);
            w.u32(bar.open);
            w.u32(bar.high);
            w.u32(bar.low);
            w.u32(bar.close);
            w.u64(bar.volume);
          }
        },
      };
    }
    case "quote": {
      const quote = body.data;
      return {
        size: QUOTE_BODY_BYTES,
        write: (w) => {
          w.i64(quote.atMs);
          w.u32(quote.price);
          w.u32(quote.previousClose);
          w.u32(quote.open);
          w.u32(quote.high);
          w.u32(quote.low);
          w.u64(quote.volume);
          w.u64(quote.tradedWon);
        },
      };
    }
    case "index": {
      const index = body.data;
      return {
        size: INDEX_BODY_BYTES,
        write: (w) => {
          w.i64(index.atMs);
          w.u32(index.levelCenti);
          w.u8(index.changeCenti !== null ? 1 : 0);
          w.i32(index.changeCenti ?? 0);
          w.u64(index.cumulativeVolume);
        },
      };
    }
    case "program": {
      const rows = body.data;
      if (rows.length > MAX_PROGRAM_ROWS_PER_FRAME) throw new FrameEncodeError(`program가 상한 ${MAX_PROGRAM_ROWS_PER_FRAME}개를 넘는다`);
      return {
        size: 2 + rows.length * PROGRAM_ROW_BYTES,
        write: (w) => {
          w.u16(rows.length);
          for (const row of rows) {
            w.i64(row.atMs);
            w.u8(row.price !== null ? 1 : 0);
            w.u32(row.price ?? 0);
            w.u64(row.sellQty);
            w.u64(row.sellAmountMw);
            w.u64(row.buyQty);
            w.u64(row.buyAmountMw);
            w.i64(row.netQty);
            w.i64(row.netQtyChange);
            w.i64(row.netAmountMw);
            w.i64(row.netAmountChangeMw);
          }
        },
      };
    }
    case "brokers": {
      const brokers = body.data;
      const rows = [...encodeBrokerRows(brokers.sells, "sells"), ...encodeBrokerRows(brokers.buys, "buys")];
      let size = 10 + BROKER_TRAILER_BYTES;
      for (const row of rows) size += 1 + row.code.length + 1 + row.name.length + 16;
      return {
        size,
        write: (w) => {
          w.i64(brokers.atMs);
          w.u8(brokers.sells.length);
          w.u8(brokers.buys.length);
          for (const row of rows) {
            w.u8(row.code.length);
            w.bytes(row.code);
            w.u8(row.name.length);
            w.bytes(row.name);
            w.u64(row.cumulativeQty);
            w.i64(row.changeQty);
          }
          w.u8(brokers.foreignNet !== null ? 1 : 0);
          w.i64(brokers.foreignNet ?? 0);
          w.u8(brokers.foreignChange !== null ? 1 : 0);
          w.i64(brokers.foreignChange ?? 0);
        },
      };
    }
    case "after_hours": {
      const afterHours = body.data;
      return {
        size: AFTER_HOURS_BODY_BYTES,
        write: (w) => {
          w.i64(afterHours.atMs);
          w.u64(afterHours.totalAsk);
          w.u64(afterHours.totalBid);
        },
      };
    }
    case "expected": {
      const expected = body.data;
      return {
        size: EXPECTED_PRICE_BODY_BYTES,
        write: (w) => {
          w.i64(expected.atMs);
          w.u32(expected.price);
          w.u32(expected.previousClose);
        },
      };
    }
    case "vi": {
      const vi = body.data;
      const rows = encodeViRows(vi.rows);
      return {
        size: 3 + rows.length * VI_ROW_BYTES,
        write: (w) => {
          w.u8(vi.reset ? 1 : 0);
          w.u16(rows.length);
          for (const { code, row } of rows) {
            const flags =
              (row.triggerPrice !== null ? VI_FLAG_TRIGGER_PRICE : 0) |
              (row.base !== null ? VI_FLAG_BASE : 0) |
              (row.triggeredAtMs !== null ? VI_FLAG_TRIGGERED_AT_MS : 0) |
              (row.releasedAtMs !== null ? VI_FLAG_RELEASED_AT_MS : 0);
            w.bytes(code);
            w.u8(tagIndex(VI_MARKETS, row.market, 1, "viMarket"));
            w.u8(row.active ? 1 : 0);
            w.u8(tagIndex(VI_DIRECTIONS, row.direction, 0, "viDirection"));
            w.u8(flags);
            w.u32(row.triggerPrice ?? 0);
            w.u32(row.base ?? 0);
            w.i64(row.triggeredAtMs ?? 0);
            w.i64(row.releasedAtMs ?? 0);
          }
        },
      };
    }
    case "whales": {
      const whales = body.data;
      const events = encodeWhaleRows(whales.events);
      const summaries = encodeWhaleSummaries(whales.summaries);
      return {
        size: 9 + events.length * WHALE_ROW_BYTES + summaries.reduce((bytes, { row }) => bytes + WHALE_SUMMARY_ROW_BYTES + row.tiers.length * WHALE_TIER_BYTES, 0),
        write: (w) => {
          w.u8(whales.reset ? 1 : 0);
          w.u32(whales.watchedCount);
          w.u16(events.length);
          for (const { code, row } of events) {
            w.u64(row.id);
            w.i64(row.at);
            w.bytes(code);
            w.u8(tagIndex(WHALE_SIDES, row.side, 1, "whaleSide"));
            w.u32(row.price);
            w.u64(row.quantity);
            w.i64(row.amountWon);
          }
          w.u16(summaries.length);
          for (const { code, row } of summaries) {
            w.bytes(code);
            w.u32(row.buyCount);
            w.u32(row.sellCount);
            w.i64(row.buyWon);
            w.i64(row.sellWon);
            w.i64(row.maxBuyWon);
            w.i64(row.maxSellWon);
            w.u32(row.lastPrice);
            w.i64(row.lastAt);
            w.u8(row.tiers.length);
            for (const tier of row.tiers) {
              w.u32(tier.minWon);
              w.u32(tier.buyCount);
              w.u32(tier.sellCount);
              w.i64(tier.buyWon);
              w.i64(tier.sellWon);
              w.i64(tier.lastAt);
            }
          }
        },
      };
    }
    default: {
      const exhaustive: never = body;
      return exhaustive;
    }
  }
}

export function encodeFeedFrame(frame: FeedFrame): Uint8Array {
  const prepared = prepareBody(frame.body);
  const out = new Uint8Array(FEED_HEADER_BYTES + prepared.size);
  const w = new Writer(out);
  const version =
    frame.body.channel === "whales"
      ? WHALE_FRAME_VERSION
      : frame.body.channel === "book" && bookRangeFlags(frame.body.data) !== 0
        ? BOOK_RANGE_FRAME_VERSION
        : FEED_FRAME_VERSION;
  w.u8(version);
  w.u8(tagIndex(KINDS, frame.kind, 1, "kind"));
  w.u8(tagIndex(CHANNELS, frame.body.channel, 1, "channel"));
  w.u8(tagIndex(VENUES, frame.venue, 0, "venue"));
  w.u32(frame.symbol);
  w.u64(frame.sequence);
  prepared.write(w);
  return out;
}
