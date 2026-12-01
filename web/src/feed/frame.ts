import type { BookLevel } from "../api/generated/contract/BookLevel";
import type { FeedBody } from "../api/generated/contract/FeedBody";
import type { FeedChannel } from "../api/generated/contract/FeedChannel";
import type { FeedFrame } from "../api/generated/contract/FeedFrame";
import type { FeedVenue } from "../api/generated/contract/FeedVenue";
import type { FrameKind } from "../api/generated/contract/FrameKind";
import type { MinuteBar } from "../api/generated/contract/MinuteBar";
import type { PrintVenue } from "../api/generated/contract/PrintVenue";
import type { TradeSide } from "../api/generated/contract/TradeSide";

export const FEED_FRAME_VERSION = 2;
export const FEED_HEADER_BYTES = 16;
export const MAX_BOOK_LEVELS = 10;
export const MAX_TRADES_PER_FRAME = 4096;
export const MAX_MINUTE_BARS = 60;
export const MINUTE_MS = 60_000;
const TRADE_PRINT_BYTES = 18;
const EXPECTED_FILL_BYTES = 13;
const MINUTE_BAR_BYTES = 32;
const BOOK_LEVEL_BYTES = 12;
const QUOTE_BODY_BYTES = 44;

const KINDS: readonly FrameKind[] = ["snapshot", "delta"];
const CHANNELS: readonly FeedChannel[] = ["trades", "book", "quote", "bars"];
const VENUES: readonly FeedVenue[] = ["combined", "krx", "nxt"];
const SIDES: readonly TradeSide[] = ["unknown", "buy", "sell"];
const PRINT_VENUES: readonly PrintVenue[] = ["unknown", "krx", "nxt"];

export class FrameDecodeError extends Error {}

function tag<T>(table: readonly T[], value: number, offset: number, field: string): T {
  const found = table[value - offset];
  if (found === undefined) throw new FrameDecodeError(`${field} 값 ${value}을 모른다`);
  return found;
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

  u16(): number {
    return this.view.getUint16(this.take(2), true);
  }

  u32(): number {
    return this.view.getUint32(this.take(4), true);
  }

  u64(): number {
    return Number(this.view.getBigUint64(this.take(8), true));
  }

  i64(): number {
    return Number(this.view.getBigInt64(this.take(8), true));
  }
}

function readLevels(r: Reader, count: number): BookLevel[] {
  const levels: BookLevel[] = [];
  for (let i = 0; i < count; i++) levels.push({ price: r.u32(), quantity: r.u64() });
  return levels;
}

function readBody(r: Reader, channel: FeedChannel): FeedBody {
  switch (channel) {
    case "trades": {
      const count = r.u16();
      if (count > MAX_TRADES_PER_FRAME) throw new FrameDecodeError(`체결 ${count}건은 상한을 넘는다`);
      if (r.remaining() < count * TRADE_PRINT_BYTES) throw new FrameDecodeError("프레임이 잘렸다");
      const data = [];
      for (let i = 0; i < count; i++) data.push({ atMs: r.i64(), price: r.u32(), quantity: r.u32(), side: tag(SIDES, r.u8(), 0, "side"), venue: tag(PRINT_VENUES, r.u8(), 0, "printVenue") });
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
      const flag = r.u8();
      if (flag > 1) throw new FrameDecodeError(`expected 값 ${flag}을 모른다`);
      const expected = { price: r.u32(), quantity: r.u64() };
      return { channel, data: { atMs, asks, bids, totalAskQuantity, totalBidQuantity, expected: flag === 1 ? expected : null } };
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
  }
}

export function decodeFeedFrame(bytes: ArrayBuffer | ArrayBufferView): FeedFrame {
  const view = bytes instanceof ArrayBuffer ? new DataView(bytes) : new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const r = new Reader(view);
  const version = r.u8();
  if (version !== FEED_FRAME_VERSION) throw new FrameDecodeError(`프레임 형식 ${version}을 모른다`);
  const kind = tag(KINDS, r.u8(), 1, "kind");
  const channel = tag(CHANNELS, r.u8(), 1, "channel");
  const venue = tag(VENUES, r.u8(), 0, "venue");
  const symbol = r.u32();
  const sequence = r.u64();
  const body = readBody(r, channel);
  if (r.remaining() !== 0) throw new FrameDecodeError(`프레임 끝에 ${r.remaining()}바이트가 남았다`);
  return { kind, venue, symbol, sequence, body };
}

function bodyBytes(body: FeedBody): number {
  switch (body.channel) {
    case "trades":
      return 2 + body.data.length * TRADE_PRINT_BYTES;
    case "book":
      return 26 + (body.data.asks.length + body.data.bids.length) * BOOK_LEVEL_BYTES + EXPECTED_FILL_BYTES;
    case "quote":
      return QUOTE_BODY_BYTES;
    case "bars":
      return 9 + body.data.bars.length * MINUTE_BAR_BYTES;
  }
}

export function encodeFeedFrame(frame: FeedFrame): Uint8Array {
  const out = new Uint8Array(FEED_HEADER_BYTES + bodyBytes(frame.body));
  const view = new DataView(out.buffer);
  let at = 0;
  const u8 = (v: number) => { view.setUint8(at, v); at += 1; };
  const u16 = (v: number) => { view.setUint16(at, v, true); at += 2; };
  const u32 = (v: number) => { view.setUint32(at, v, true); at += 4; };
  const u64 = (v: number) => { view.setBigUint64(at, BigInt(v), true); at += 8; };
  const i64 = (v: number) => { view.setBigInt64(at, BigInt(v), true); at += 8; };
  u8(FEED_FRAME_VERSION);
  u8(KINDS.indexOf(frame.kind) + 1);
  u8(CHANNELS.indexOf(frame.body.channel) + 1);
  u8(VENUES.indexOf(frame.venue));
  u32(frame.symbol);
  u64(frame.sequence);
  const body = frame.body;
  switch (body.channel) {
    case "trades":
      u16(body.data.length);
      for (const print of body.data) {
        i64(print.atMs);
        u32(print.price);
        u32(print.quantity);
        u8(SIDES.indexOf(print.side));
        u8(PRINT_VENUES.indexOf(print.venue));
      }
      break;
    case "book":
      i64(body.data.atMs);
      u64(body.data.totalAskQuantity);
      u64(body.data.totalBidQuantity);
      u8(body.data.asks.length);
      u8(body.data.bids.length);
      for (const level of [...body.data.asks, ...body.data.bids]) {
        u32(level.price);
        u64(level.quantity);
      }
      u8(body.data.expected ? 1 : 0);
      u32(body.data.expected?.price ?? 0);
      u64(body.data.expected?.quantity ?? 0);
      break;
    case "bars":
      i64(body.data.coveredFromMs);
      u8(body.data.bars.length);
      for (const bar of body.data.bars) {
        i64(bar.startMs);
        u32(bar.open);
        u32(bar.high);
        u32(bar.low);
        u32(bar.close);
        u64(bar.volume);
      }
      break;
    case "quote":
      i64(body.data.atMs);
      u32(body.data.price);
      u32(body.data.previousClose);
      u32(body.data.open);
      u32(body.data.high);
      u32(body.data.low);
      u64(body.data.volume);
      u64(body.data.tradedWon);
      break;
  }
  return out;
}
