import type { BookLevel } from "../../api/generated/contract/BookLevel";
import type { BrokerRow } from "../../api/generated/contract/BrokerRow";
import type { FeedVenue } from "../../api/generated/contract/FeedVenue";
import type { PrintVenue } from "../../api/generated/contract/PrintVenue";
import type { ProgramRow } from "../../api/generated/contract/ProgramRow";
import type { TradePrint } from "../../api/generated/contract/TradePrint";
import type { TradeSide } from "../../api/generated/contract/TradeSide";
import type { EngineMarketData } from "./types";

export const MARKET_WIRE_VERSION = 1;

const TAG_TRADES = 0;
const TAG_BOOK = 1;
const TAG_PROGRAM = 2;
const TAG_BROKERS = 3;

const MAX_U8 = 0xff;
const MAX_U16 = 0xffff;

const VENUES: readonly FeedVenue[] = ["combined", "krx", "nxt"];
const SIDES: readonly TradeSide[] = ["unknown", "buy", "sell"];
const PRINT_VENUES: readonly PrintVenue[] = ["unknown", "krx", "nxt"];

const TRADE_PRINT_BYTES = 18;
const BOOK_LEVEL_BYTES = 12;
const PROGRAM_ROW_BYTES = 77;

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function assertRange(value: number, max: number, label: string): void {
  if (value > max) throw new RangeError(`${label} 길이 ${value}가 상한 ${max}를 넘는다`);
}

function venueCode(venue: FeedVenue): number {
  return venue === "combined" ? 0 : venue === "krx" ? 1 : 2;
}

function sideCode(side: TradeSide): number {
  return side === "unknown" ? 0 : side === "buy" ? 1 : 2;
}

function printVenueCode(venue: PrintVenue): number {
  return venue === "unknown" ? 0 : venue === "krx" ? 1 : 2;
}

function isAscii(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) >= 0x80) return false;
  }
  return true;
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

function stringByteLength(text: string, utf8Cache: Map<string, Uint8Array> | null, createCache: () => Map<string, Uint8Array>): number {
  if (isAscii(text)) {
    assertRange(text.length, MAX_U8, "문자열");
    return text.length;
  }
  const cache = utf8Cache ?? createCache();
  let bytes = cache.get(text);
  if (!bytes) {
    bytes = UTF8_ENCODER.encode(text);
    assertRange(bytes.length, MAX_U8, "문자열");
    cache.set(text, bytes);
  }
  return bytes.length;
}

function writeString(out: Uint8Array, at: number, text: string, utf8Cache: Map<string, Uint8Array> | null): number {
  const cached = utf8Cache?.get(text);
  if (cached) {
    out[at] = cached.length;
    out.set(cached, at + 1);
    return at + 1 + cached.length;
  }
  out[at] = text.length;
  for (let i = 0; i < text.length; i += 1) out[at + 1 + i] = text.charCodeAt(i);
  return at + 1 + text.length;
}

export function encodeMarketBatch(data: readonly EngineMarketData[]): ArrayBuffer {
  assertRange(data.length, MAX_U16, "배치");
  let utf8Cache: Map<string, Uint8Array> | null = null;
  const ensureUtf8 = () => (utf8Cache ??= new Map());
  let size = 3;
  for (let i = 0; i < data.length; i += 1) {
    const item = data[i]!;
    size += 2 + stringByteLength(item.symbol, utf8Cache, ensureUtf8);
    switch (item.type) {
      case "trades":
        assertRange(item.prints.length, MAX_U16, "체결");
        size += 3 + item.prints.length * TRADE_PRINT_BYTES;
        break;
      case "book":
        assertRange(item.state.asks.length, MAX_U8, "매도호가");
        assertRange(item.state.bids.length, MAX_U8, "매수호가");
        size += 28 + (item.state.asks.length + item.state.bids.length) * BOOK_LEVEL_BYTES + (item.state.expected ? BOOK_LEVEL_BYTES : 0);
        break;
      case "program":
        assertRange(item.rows.length, MAX_U16, "프로그램");
        size += 2 + item.rows.length * PROGRAM_ROW_BYTES;
        break;
      case "brokers": {
        assertRange(item.state.sells.length, MAX_U8, "매도거래원");
        assertRange(item.state.buys.length, MAX_U8, "매수거래원");
        size += 11 + (item.state.foreignNet !== null ? 8 : 0) + (item.state.foreignChange !== null ? 8 : 0);
        for (const rows of [item.state.sells, item.state.buys]) {
          for (const row of rows) {
            size += 1 + stringByteLength(row.code, utf8Cache, ensureUtf8) + 1 + stringByteLength(row.name, utf8Cache, ensureUtf8) + 16;
          }
        }
        break;
      }
    }
  }
  const buffer = new ArrayBuffer(size);
  const out = new Uint8Array(buffer);
  const view = new DataView(buffer);
  let at = 0;
  view.setUint8(at, MARKET_WIRE_VERSION);
  at += 1;
  view.setUint16(at, data.length, true);
  at += 2;
  for (let i = 0; i < data.length; i += 1) {
    const item = data[i]!;
    switch (item.type) {
      case "trades": {
        view.setUint8(at, TAG_TRADES);
        at = writeString(out, at + 1, item.symbol, utf8Cache);
        view.setUint8(at, venueCode(item.venue));
        at += 1;
        view.setUint16(at, item.prints.length, true);
        at += 2;
        for (let p = 0; p < item.prints.length; p += 1) {
          const print = item.prints[p]!;
          view.setFloat64(at, print.atMs, true);
          view.setUint32(at + 8, print.price, true);
          view.setUint32(at + 12, print.quantity, true);
          view.setUint8(at + 16, sideCode(print.side));
          view.setUint8(at + 17, printVenueCode(print.venue));
          at += TRADE_PRINT_BYTES;
        }
        break;
      }
      case "book": {
        const book = item.state;
        view.setUint8(at, TAG_BOOK);
        at = writeString(out, at + 1, item.symbol, utf8Cache);
        view.setUint8(at, venueCode(item.venue));
        view.setFloat64(at + 1, book.atMs, true);
        view.setFloat64(at + 9, book.totalAskQuantity, true);
        view.setFloat64(at + 17, book.totalBidQuantity, true);
        view.setUint8(at + 25, book.asks.length);
        view.setUint8(at + 26, book.bids.length);
        view.setUint8(at + 27, book.expected ? 1 : 0);
        at += 28;
        for (let l = 0; l < book.asks.length; l += 1) {
          const level = book.asks[l]!;
          view.setUint32(at, level.price, true);
          view.setFloat64(at + 4, level.quantity, true);
          at += BOOK_LEVEL_BYTES;
        }
        for (let l = 0; l < book.bids.length; l += 1) {
          const level = book.bids[l]!;
          view.setUint32(at, level.price, true);
          view.setFloat64(at + 4, level.quantity, true);
          at += BOOK_LEVEL_BYTES;
        }
        if (book.expected) {
          view.setUint32(at, book.expected.price, true);
          view.setFloat64(at + 4, book.expected.quantity, true);
          at += BOOK_LEVEL_BYTES;
        }
        break;
      }
      case "program": {
        view.setUint8(at, TAG_PROGRAM);
        at = writeString(out, at + 1, item.symbol, utf8Cache);
        view.setUint16(at, item.rows.length, true);
        at += 2;
        for (let r = 0; r < item.rows.length; r += 1) {
          const row = item.rows[r]!;
          view.setFloat64(at, row.atMs, true);
          view.setUint8(at + 8, row.price !== null ? 1 : 0);
          view.setUint32(at + 9, row.price ?? 0, true);
          view.setFloat64(at + 13, row.sellQty, true);
          view.setFloat64(at + 21, row.sellAmountMw, true);
          view.setFloat64(at + 29, row.buyQty, true);
          view.setFloat64(at + 37, row.buyAmountMw, true);
          view.setFloat64(at + 45, row.netQty, true);
          view.setFloat64(at + 53, row.netQtyChange, true);
          view.setFloat64(at + 61, row.netAmountMw, true);
          view.setFloat64(at + 69, row.netAmountChangeMw, true);
          at += PROGRAM_ROW_BYTES;
        }
        break;
      }
      case "brokers": {
        const state = item.state;
        const flags = (state.foreignNet !== null ? 1 : 0) | (state.foreignChange !== null ? 2 : 0);
        view.setUint8(at, TAG_BROKERS);
        at = writeString(out, at + 1, item.symbol, utf8Cache);
        view.setFloat64(at, state.atMs, true);
        view.setUint8(at + 8, state.sells.length);
        view.setUint8(at + 9, state.buys.length);
        view.setUint8(at + 10, flags);
        at += 11;
        if (state.foreignNet !== null) {
          view.setFloat64(at, state.foreignNet, true);
          at += 8;
        }
        if (state.foreignChange !== null) {
          view.setFloat64(at, state.foreignChange, true);
          at += 8;
        }
        for (const rows of [state.sells, state.buys]) {
          for (const row of rows) {
            at = writeString(out, at, row.code, utf8Cache);
            at = writeString(out, at, row.name, utf8Cache);
            view.setFloat64(at, row.cumulativeQty, true);
            view.setFloat64(at + 8, row.changeQty, true);
            at += 16;
          }
        }
        break;
      }
    }
  }
  return buffer;
}

class WireReader {
  at = 0;
  readonly bytes: Uint8Array;
  readonly view: DataView;

  constructor(buffer: ArrayBuffer) {
    this.bytes = new Uint8Array(buffer);
    this.view = new DataView(buffer);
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

export function decodeMarketBatch(buffer: ArrayBuffer): EngineMarketData[] | null {
  const r = new WireReader(buffer);
  if (!r.has(3)) return null;
  if (r.u8() !== MARKET_WIRE_VERSION) return null;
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
        if (venue === undefined || !r.has(printCount * TRADE_PRINT_BYTES)) return null;
        const prints: TradePrint[] = new Array<TradePrint>(printCount);
        for (let p = 0; p < printCount; p += 1) {
          const atMs = r.f64();
          const price = r.u32();
          const quantity = r.u32();
          const side = SIDES[r.u8()];
          const printVenue = PRINT_VENUES[r.u8()];
          if (side === undefined || printVenue === undefined) return null;
          prints[p] = { atMs, price, quantity, side, venue: printVenue };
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
        const hasExpected = r.u8();
        if (hasExpected > 1) return null;
        const asks = readLevels(r, askCount);
        const bids = readLevels(r, bidCount);
        if (asks === null || bids === null) return null;
        let expected: { price: number; quantity: number } | null = null;
        if (hasExpected === 1) {
          if (!r.has(BOOK_LEVEL_BYTES)) return null;
          expected = { price: r.u32(), quantity: r.f64() };
        }
        out[i] = { type: "book", symbol, venue, state: { atMs, asks, bids, totalAskQuantity, totalBidQuantity, expected } };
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
      default:
        return null;
    }
  }
  return r.at === r.view.byteLength ? out : null;
}
