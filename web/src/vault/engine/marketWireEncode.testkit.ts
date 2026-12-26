import type { FeedVenue } from "../../api/generated/contract/FeedVenue";
import type { PrintVenue } from "../../api/generated/contract/PrintVenue";
import type { TradeSide } from "../../api/generated/contract/TradeSide";
import { MARKET_WIRE_VERSION } from "./marketWire";
import type { EngineMarketData } from "./types";

const TAG_TRADES = 0;
const TAG_BOOK = 1;
const TAG_PROGRAM = 2;
const TAG_BROKERS = 3;
const TAG_QUOTE = 4;
const TAG_INDEX = 5;
const TAG_AFTER_HOURS = 6;
const TAG_EXPECTED = 7;

const MAX_U8 = 0xff;
const MAX_U16 = 0xffff;

const TRADE_PRINT_BYTES = 27;
const TRADE_FLAG_STRENGTH = 1 << 0;
const TRADE_FLAG_SAME_TIME_RATIO = 1 << 1;
const BOOK_LEVEL_BYTES = 12;
const BOOK_FLAG_EXPECTED = 1 << 0;
const BOOK_FLAG_MAX_ASK = 1 << 1;
const BOOK_FLAG_MIN_BID = 1 << 2;
const PROGRAM_ROW_BYTES = 77;
const QUOTE_STATE_BYTES = 45;
const INDEX_STATE_BYTES = 25;
const AFTER_HOURS_STATE_BYTES = 24;
const EXPECTED_STATE_BYTES = 16;

const UTF8_ENCODER = new TextEncoder();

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
        size +=
          28 +
          (item.state.asks.length + item.state.bids.length) * BOOK_LEVEL_BYTES +
          (item.state.expected ? BOOK_LEVEL_BYTES : 0) +
          (item.state.extractedRange?.maxAsk !== undefined ? 4 : 0) +
          (item.state.extractedRange?.minBid !== undefined ? 4 : 0);
        break;
      case "quote":
        size += QUOTE_STATE_BYTES;
        break;
      case "index":
        size += INDEX_STATE_BYTES;
        break;
      case "after_hours":
        size += AFTER_HOURS_STATE_BYTES;
        break;
      case "expected":
        size += EXPECTED_STATE_BYTES;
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
          const flags = (print.strengthCenti !== undefined ? TRADE_FLAG_STRENGTH : 0) | (print.sameTimeRatioCenti !== undefined ? TRADE_FLAG_SAME_TIME_RATIO : 0);
          view.setFloat64(at, print.atMs, true);
          view.setUint32(at + 8, print.price, true);
          view.setUint32(at + 12, print.quantity, true);
          view.setUint8(at + 16, sideCode(print.side));
          view.setUint8(at + 17, printVenueCode(print.venue));
          view.setUint8(at + 18, flags);
          view.setUint32(at + 19, print.strengthCenti ?? 0, true);
          view.setUint32(at + 23, print.sameTimeRatioCenti ?? 0, true);
          at += TRADE_PRINT_BYTES;
        }
        break;
      }
      case "book": {
        const book = item.state;
        const maxAsk = book.extractedRange?.maxAsk;
        const minBid = book.extractedRange?.minBid;
        const flags =
          (book.expected ? BOOK_FLAG_EXPECTED : 0) |
          (maxAsk !== undefined ? BOOK_FLAG_MAX_ASK : 0) |
          (minBid !== undefined ? BOOK_FLAG_MIN_BID : 0);
        view.setUint8(at, TAG_BOOK);
        at = writeString(out, at + 1, item.symbol, utf8Cache);
        view.setUint8(at, venueCode(item.venue));
        view.setFloat64(at + 1, book.atMs, true);
        view.setFloat64(at + 9, book.totalAskQuantity, true);
        view.setFloat64(at + 17, book.totalBidQuantity, true);
        view.setUint8(at + 25, book.asks.length);
        view.setUint8(at + 26, book.bids.length);
        view.setUint8(at + 27, flags);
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
        if (maxAsk !== undefined) {
          view.setUint32(at, maxAsk, true);
          at += 4;
        }
        if (minBid !== undefined) {
          view.setUint32(at, minBid, true);
          at += 4;
        }
        break;
      }
      case "quote": {
        const quote = item.state;
        view.setUint8(at, TAG_QUOTE);
        at = writeString(out, at + 1, item.symbol, utf8Cache);
        view.setUint8(at, venueCode(item.venue));
        view.setFloat64(at + 1, quote.atMs, true);
        view.setUint32(at + 9, quote.price, true);
        view.setUint32(at + 13, quote.previousClose, true);
        view.setUint32(at + 17, quote.open, true);
        view.setUint32(at + 21, quote.high, true);
        view.setUint32(at + 25, quote.low, true);
        view.setFloat64(at + 29, quote.volume, true);
        view.setFloat64(at + 37, quote.tradedWon, true);
        at += QUOTE_STATE_BYTES;
        break;
      }
      case "index": {
        const index = item.state;
        view.setUint8(at, TAG_INDEX);
        at = writeString(out, at + 1, item.symbol, utf8Cache);
        view.setFloat64(at, index.atMs, true);
        view.setUint32(at + 8, index.levelCenti, true);
        view.setUint8(at + 12, index.changeCenti !== null ? 1 : 0);
        view.setInt32(at + 13, index.changeCenti ?? 0, true);
        view.setFloat64(at + 17, index.cumulativeVolume, true);
        at += INDEX_STATE_BYTES;
        break;
      }
      case "expected": {
        view.setUint8(at, TAG_EXPECTED);
        at = writeString(out, at + 1, item.symbol, utf8Cache);
        view.setFloat64(at, item.state.atMs, true);
        view.setUint32(at + 8, item.state.price, true);
        view.setUint32(at + 12, item.state.previousClose, true);
        at += EXPECTED_STATE_BYTES;
        break;
      }
      case "after_hours": {
        view.setUint8(at, TAG_AFTER_HOURS);
        at = writeString(out, at + 1, item.symbol, utf8Cache);
        view.setFloat64(at, item.state.atMs, true);
        view.setFloat64(at + 8, item.state.totalAsk, true);
        view.setFloat64(at + 16, item.state.totalBid, true);
        at += AFTER_HOURS_STATE_BYTES;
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
