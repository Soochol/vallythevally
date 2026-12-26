import type { BookLevel } from "../../api/generated/contract/BookLevel";
import type { BookRange } from "../../api/generated/contract/BookRange";
import type { BrokerRow } from "../../api/generated/contract/BrokerRow";
import type { FeedVenue } from "../../api/generated/contract/FeedVenue";
import type { PrintVenue } from "../../api/generated/contract/PrintVenue";
import type { ProgramRow } from "../../api/generated/contract/ProgramRow";
import type { TradePrint } from "../../api/generated/contract/TradePrint";
import type { TradeSide } from "../../api/generated/contract/TradeSide";
import type { EngineMarketData } from "./types";

export const MARKET_WIRE_VERSION = 4;
const LEGACY_V3_MARKET_WIRE_VERSION = 3;
const LEGACY_V2_MARKET_WIRE_VERSION = 2;
const LEGACY_V1_MARKET_WIRE_VERSION = 1;

function isSupportedMarketWireVersion(version: number): boolean {
  return (
    version === MARKET_WIRE_VERSION || version === LEGACY_V3_MARKET_WIRE_VERSION || version === LEGACY_V2_MARKET_WIRE_VERSION || version === LEGACY_V1_MARKET_WIRE_VERSION
  );
}

const TAG_TRADES = 0;
const TAG_BOOK = 1;
const TAG_PROGRAM = 2;
const TAG_BROKERS = 3;
const TAG_QUOTE = 4;
const TAG_INDEX = 5;
const TAG_AFTER_HOURS = 6;
const TAG_EXPECTED = 7;

const MAX_U16 = 0xffff;

const VENUES: readonly FeedVenue[] = ["combined", "krx", "nxt"];
const SIDES: readonly TradeSide[] = ["unknown", "buy", "sell"];
const PRINT_VENUES: readonly PrintVenue[] = ["unknown", "krx", "nxt"];

const TRADE_PRINT_BYTES = 27;
const LEGACY_TRADE_PRINT_BYTES = 18;
const TRADE_FLAG_STRENGTH = 1 << 0;
const TRADE_FLAG_SAME_TIME_RATIO = 1 << 1;
const TRADE_FLAGS_MASK = 0x03;
const BOOK_LEVEL_BYTES = 12;
const BOOK_FLAG_EXPECTED = 1 << 0;
const BOOK_FLAG_MAX_ASK = 1 << 1;
const BOOK_FLAG_MIN_BID = 1 << 2;
const BOOK_FLAGS_MASK = 0x07;
const PROGRAM_ROW_BYTES = 77;
const QUOTE_STATE_BYTES = 45;
const INDEX_STATE_BYTES = 25;
const AFTER_HOURS_STATE_BYTES = 24;
const EXPECTED_STATE_BYTES = 16;

const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export interface MarketItemRef {
  readonly version: number;
  readonly symbol: string;
  readonly coalesceKey: string | null;
  readonly bytes: Uint8Array;
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  if (length === 6) {
    return String.fromCharCode(
      bytes[offset]!,
      bytes[offset + 1]!,
      bytes[offset + 2]!,
      bytes[offset + 3]!,
      bytes[offset + 4]!,
      bytes[offset + 5]!,
    );
  }
  let out = "";
  for (let i = 0; i < length; i += 1) out += String.fromCharCode(bytes[offset + i]!);
  return out;
}

class WireReader {
  at = 0;
  readonly bytes: Uint8Array;
  readonly view: DataView;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  has(count: number): boolean {
    return this.at + count <= this.view.byteLength;
  }

  u8(): number {
    const value = this.view.getUint8(this.at);
    this.at += 1;
    return value;
  }

  u16(): number {
    const value = this.view.getUint16(this.at, true);
    this.at += 2;
    return value;
  }

  u32(): number {
    const value = this.view.getUint32(this.at, true);
    this.at += 4;
    return value;
  }

  i32(): number {
    const value = this.view.getInt32(this.at, true);
    this.at += 4;
    return value;
  }

  f64(): number {
    const value = this.view.getFloat64(this.at, true);
    this.at += 8;
    return value;
  }

  shortString(): string | null {
    if (!this.has(1)) return null;
    const len = this.u8();
    if (!this.has(len)) return null;
    const start = this.at;
    this.at += len;
    for (let i = 0; i < len; i += 1) {
      if (this.bytes[start + i]! >= 0x80) {
        try {
          return UTF8_DECODER.decode(this.bytes.subarray(start, start + len));
        } catch {
          return null;
        }
      }
    }
    return readAscii(this.bytes, start, len);
  }

  skipShortString(): boolean {
    if (!this.has(1)) return false;
    const len = this.u8();
    if (!this.has(len)) return false;
    this.at += len;
    return true;
  }
}

interface BookFlags {
  readonly hasExpected: boolean;
  readonly hasMaxAsk: boolean;
  readonly hasMinBid: boolean;
  readonly rangeBytes: number;
}

function parseBookFlags(version: number, flags: number): BookFlags | null {
  const hasRangeSupport = version >= LEGACY_V3_MARKET_WIRE_VERSION;
  if (hasRangeSupport ? (flags & ~BOOK_FLAGS_MASK) !== 0 : flags > 1) return null;
  const hasExpected = (flags & BOOK_FLAG_EXPECTED) !== 0;
  const hasMaxAsk = hasRangeSupport && (flags & BOOK_FLAG_MAX_ASK) !== 0;
  const hasMinBid = hasRangeSupport && (flags & BOOK_FLAG_MIN_BID) !== 0;
  return { hasExpected, hasMaxAsk, hasMinBid, rangeBytes: (hasMaxAsk ? 4 : 0) + (hasMinBid ? 4 : 0) };
}

export function skimMarketBatch(batch: Uint8Array): MarketItemRef[] | null {
  const r = new WireReader(batch);
  if (!r.has(3)) return null;
  const version = r.u8();
  if (!isSupportedMarketWireVersion(version)) return null;
  const printBytes = version === LEGACY_V1_MARKET_WIRE_VERSION ? LEGACY_TRADE_PRINT_BYTES : TRADE_PRINT_BYTES;
  const count = r.u16();
  const items: MarketItemRef[] = new Array<MarketItemRef>(count);
  for (let i = 0; i < count; i += 1) {
    const start = r.at;
    if (!r.has(1)) return null;
    const tag = r.u8();
    const symbol = r.shortString();
    if (symbol === null) return null;
    let coalesceKey: string | null = null;
    switch (tag) {
      case TAG_TRADES: {
        if (!r.has(3)) return null;
        const venue = r.u8();
        const printCount = r.u16();
        if (VENUES[venue] === undefined || !r.has(printCount * printBytes)) return null;
        r.at += printCount * printBytes;
        break;
      }
      case TAG_BOOK: {
        if (!r.has(28)) return null;
        const venue = r.u8();
        if (VENUES[venue] === undefined) return null;
        r.at += 24;
        const askCount = r.u8();
        const bidCount = r.u8();
        const flags = parseBookFlags(version, r.u8());
        if (flags === null) return null;
        const need = (askCount + bidCount + (flags.hasExpected ? 1 : 0)) * BOOK_LEVEL_BYTES + flags.rangeBytes;
        if (!r.has(need)) return null;
        r.at += need;
        coalesceKey = `book|${symbol}|${venue}`;
        break;
      }
      case TAG_PROGRAM: {
        if (!r.has(2)) return null;
        const rowCount = r.u16();
        if (!r.has(rowCount * PROGRAM_ROW_BYTES)) return null;
        r.at += rowCount * PROGRAM_ROW_BYTES;
        break;
      }
      case TAG_BROKERS: {
        if (!r.has(11)) return null;
        r.at += 8;
        const sellCount = r.u8();
        const buyCount = r.u8();
        const flags = r.u8();
        if ((flags & ~3) !== 0) return null;
        const ext = ((flags & 1) !== 0 ? 8 : 0) + ((flags & 2) !== 0 ? 8 : 0);
        if (!r.has(ext)) return null;
        r.at += ext;
        for (let b = 0; b < sellCount + buyCount; b += 1) {
          if (!r.skipShortString() || !r.skipShortString() || !r.has(16)) return null;
          r.at += 16;
        }
        break;
      }
      case TAG_QUOTE: {
        if (!r.has(QUOTE_STATE_BYTES)) return null;
        const venue = r.u8();
        if (VENUES[venue] === undefined) return null;
        r.at += QUOTE_STATE_BYTES - 1;
        coalesceKey = `quote|${symbol}|${venue}`;
        break;
      }
      case TAG_INDEX: {
        if (!r.has(INDEX_STATE_BYTES)) return null;
        r.at += 12;
        const hasChange = r.u8();
        if (hasChange > 1) return null;
        r.at += 12;
        coalesceKey = `index|${symbol}`;
        break;
      }
      case TAG_AFTER_HOURS: {
        if (!r.has(AFTER_HOURS_STATE_BYTES)) return null;
        r.at += AFTER_HOURS_STATE_BYTES;
        coalesceKey = `after_hours|${symbol}`;
        break;
      }
      case TAG_EXPECTED: {
        if (!r.has(EXPECTED_STATE_BYTES)) return null;
        r.at += EXPECTED_STATE_BYTES;
        coalesceKey = `expected|${symbol}`;
        break;
      }
      default:
        return null;
    }
    items[i] = { version, symbol, coalesceKey, bytes: batch.subarray(start, r.at) };
  }
  return r.at === batch.byteLength ? items : null;
}

export function joinMarketItems(items: readonly MarketItemRef[]): ArrayBuffer {
  if (items.length > MAX_U16) throw new RangeError(`배치 길이 ${items.length}가 상한 ${MAX_U16}를 넘는다`);
  const version = items[0]?.version ?? MARKET_WIRE_VERSION;
  let size = 3;
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;
    if (item.version !== version) throw new RangeError(`시세 배치 판 혼재: ${version} vs ${item.version}`);
    size += item.bytes.byteLength;
  }
  const buffer = new ArrayBuffer(size);
  const out = new Uint8Array(buffer);
  const view = new DataView(buffer);
  out[0] = version;
  view.setUint16(1, items.length, true);
  let at = 3;
  for (let i = 0; i < items.length; i += 1) {
    const slice = items[i]!.bytes;
    out.set(slice, at);
    at += slice.byteLength;
  }
  return buffer;
}

function readLevels(r: WireReader, count: number): BookLevel[] | null {
  if (!r.has(count * BOOK_LEVEL_BYTES)) return null;
  const levels: BookLevel[] = new Array<BookLevel>(count);
  for (let i = 0; i < count; i += 1) levels[i] = { price: r.u32(), quantity: r.f64() };
  return levels;
}

function readBrokerRows(r: WireReader, count: number): BrokerRow[] | null {
  const rows: BrokerRow[] = new Array<BrokerRow>(count);
  for (let i = 0; i < count; i += 1) {
    const code = r.shortString();
    const name = r.shortString();
    if (code === null || name === null || !r.has(16)) return null;
    rows[i] = { code, name, cumulativeQty: r.f64(), changeQty: r.f64() };
  }
  return rows;
}

function withBookExpected(item: EngineMarketData): EngineMarketData[] {
  if (item.type !== "book" || item.venue !== "combined") return [item];
  const { atMs, expected } = item.state;
  if (expected === null || !(expected.price > 0)) return [item];
  return [item, { type: "expected", symbol: item.symbol, state: { atMs, price: expected.price, previousClose: 0 } }];
}

export function decodeMarketBatch(buffer: ArrayBuffer): EngineMarketData[] | null {
  const r = new WireReader(new Uint8Array(buffer));
  if (!r.has(3)) return null;
  const version = r.u8();
  if (!isSupportedMarketWireVersion(version)) return null;
  const printBytes = version === LEGACY_V1_MARKET_WIRE_VERSION ? LEGACY_TRADE_PRINT_BYTES : TRADE_PRINT_BYTES;
  const count = r.u16();
  const out: EngineMarketData[] = new Array<EngineMarketData>(count);
  for (let i = 0; i < count; i += 1) {
    if (!r.has(1)) return null;
    const tag = r.u8();
    const symbol = r.shortString();
    if (symbol === null) return null;
    switch (tag) {
      case TAG_TRADES: {
        if (!r.has(3)) return null;
        const venue = VENUES[r.u8()];
        const printCount = r.u16();
        if (venue === undefined || !r.has(printCount * printBytes)) return null;
        const prints: TradePrint[] = new Array<TradePrint>(printCount);
        for (let p = 0; p < printCount; p += 1) {
          const atMs = r.f64();
          const price = r.u32();
          const quantity = r.u32();
          const side = SIDES[r.u8()];
          const printVenue = PRINT_VENUES[r.u8()];
          if (side === undefined || printVenue === undefined) return null;
          if (version === LEGACY_V1_MARKET_WIRE_VERSION) {
            prints[p] = { atMs, price, quantity, side, venue: printVenue };
            continue;
          }
          const flags = r.u8();
          if ((flags & ~TRADE_FLAGS_MASK) !== 0) return null;
          const strengthCenti = r.u32();
          const sameTimeRatioCenti = r.u32();
          prints[p] = {
            atMs,
            price,
            quantity,
            side,
            venue: printVenue,
            ...((flags & TRADE_FLAG_STRENGTH) !== 0 ? { strengthCenti } : {}),
            ...((flags & TRADE_FLAG_SAME_TIME_RATIO) !== 0 ? { sameTimeRatioCenti } : {}),
          };
        }
        out[i] = { type: "trades", symbol, venue, prints };
        break;
      }
      case TAG_BOOK: {
        if (!r.has(28)) return null;
        const venue = VENUES[r.u8()];
        if (venue === undefined) return null;
        const atMs = r.f64();
        const totalAskQuantity = r.f64();
        const totalBidQuantity = r.f64();
        const askCount = r.u8();
        const bidCount = r.u8();
        const flags = parseBookFlags(version, r.u8());
        if (flags === null) return null;
        const asks = readLevels(r, askCount);
        const bids = readLevels(r, bidCount);
        if (asks === null || bids === null) return null;
        let expected: { price: number; quantity: number } | null = null;
        if (flags.hasExpected) {
          if (!r.has(BOOK_LEVEL_BYTES)) return null;
          expected = { price: r.u32(), quantity: r.f64() };
        }
        let extractedRange: BookRange | undefined;
        if (flags.rangeBytes > 0) {
          if (!r.has(flags.rangeBytes)) return null;
          const maxAsk = flags.hasMaxAsk ? r.u32() : undefined;
          const minBid = flags.hasMinBid ? r.u32() : undefined;
          extractedRange = {
            ...(maxAsk !== undefined ? { maxAsk } : {}),
            ...(minBid !== undefined ? { minBid } : {}),
          };
        }
        out[i] = {
          type: "book",
          symbol,
          venue,
          state: {
            atMs,
            asks,
            bids,
            totalAskQuantity,
            totalBidQuantity,
            expected,
            ...(extractedRange !== undefined ? { extractedRange } : {}),
          },
        };
        break;
      }
      case TAG_PROGRAM: {
        if (!r.has(2)) return null;
        const rowCount = r.u16();
        if (!r.has(rowCount * PROGRAM_ROW_BYTES)) return null;
        const rows: ProgramRow[] = new Array<ProgramRow>(rowCount);
        for (let p = 0; p < rowCount; p += 1) {
          const atMs = r.f64();
          const hasPrice = r.u8();
          if (hasPrice > 1) return null;
          const price = r.u32();
          rows[p] = {
            atMs,
            price: hasPrice === 1 ? price : null,
            sellQty: r.f64(),
            sellAmountMw: r.f64(),
            buyQty: r.f64(),
            buyAmountMw: r.f64(),
            netQty: r.f64(),
            netQtyChange: r.f64(),
            netAmountMw: r.f64(),
            netAmountChangeMw: r.f64(),
          };
        }
        out[i] = { type: "program", symbol, rows };
        break;
      }
      case TAG_BROKERS: {
        if (!r.has(11)) return null;
        const atMs = r.f64();
        const sellCount = r.u8();
        const buyCount = r.u8();
        const flags = r.u8();
        if ((flags & ~3) !== 0) return null;
        let foreignNet: number | null = null;
        if ((flags & 1) !== 0) {
          if (!r.has(8)) return null;
          foreignNet = r.f64();
        }
        let foreignChange: number | null = null;
        if ((flags & 2) !== 0) {
          if (!r.has(8)) return null;
          foreignChange = r.f64();
        }
        const sells = readBrokerRows(r, sellCount);
        const buys = readBrokerRows(r, buyCount);
        if (sells === null || buys === null) return null;
        out[i] = { type: "brokers", symbol, state: { atMs, sells, buys, foreignNet, foreignChange } };
        break;
      }
      case TAG_QUOTE: {
        if (!r.has(QUOTE_STATE_BYTES)) return null;
        const venue = VENUES[r.u8()];
        if (venue === undefined) return null;
        const atMs = r.f64();
        const price = r.u32();
        const previousClose = r.u32();
        const open = r.u32();
        const high = r.u32();
        const low = r.u32();
        const volume = r.f64();
        const tradedWon = r.f64();
        out[i] = { type: "quote", symbol, venue, state: { atMs, price, previousClose, open, high, low, volume, tradedWon } };
        break;
      }
      case TAG_INDEX: {
        if (!r.has(INDEX_STATE_BYTES)) return null;
        const atMs = r.f64();
        const levelCenti = r.u32();
        const hasChange = r.u8();
        if (hasChange > 1) return null;
        const rawChange = r.i32();
        const cumulativeVolume = r.f64();
        out[i] = {
          type: "index",
          symbol,
          state: { atMs, levelCenti, changeCenti: hasChange === 1 ? rawChange : null, cumulativeVolume },
        };
        break;
      }
      case TAG_AFTER_HOURS: {
        if (!r.has(AFTER_HOURS_STATE_BYTES)) return null;
        const atMs = r.f64();
        const totalAsk = r.f64();
        const totalBid = r.f64();
        out[i] = { type: "after_hours", symbol, state: { atMs, totalAsk, totalBid } };
        break;
      }
      case TAG_EXPECTED: {
        if (!r.has(EXPECTED_STATE_BYTES)) return null;
        const atMs = r.f64();
        const price = r.u32();
        const previousClose = r.u32();
        out[i] = { type: "expected", symbol, state: { atMs, price, previousClose } };
        break;
      }
      default:
        return null;
    }
  }
  if (r.at !== r.view.byteLength) return null;
  return version === MARKET_WIRE_VERSION ? out : out.flatMap(withBookExpected);
}
