import { describe, expect, test } from "vitest";
import { MARKET_COALESCE_MS, MarketBatcher, type BatcherTiming } from "./batcher";
import { decodeMarketBatch, joinMarketItems, skimMarketBatch, type MarketItemRef } from "./marketWire";
import { encodeMarketBatch } from "./marketWireEncode.testkit";
import { FakeClock } from "./testkit";
import type { EngineMarketData } from "./types";

const book = (symbol: string, atMs: number): EngineMarketData => ({ type: "book", symbol, venue: "combined", state: { atMs, asks: [], bids: [], totalAskQuantity: 0, totalBidQuantity: 0, expected: null } });
const quote = (symbol: string, atMs: number, price: number): EngineMarketData => ({ type: "quote", symbol, venue: "combined", state: { atMs, price, previousClose: 70_000, open: 70_000, high: price, low: 70_000, volume: atMs, tradedWon: atMs * price } });
const program = (symbol: string): EngineMarketData => ({ type: "program", symbol, rows: [] });
const refsOf = (data: readonly EngineMarketData[]): MarketItemRef[] => skimMarketBatch(new Uint8Array(encodeMarketBatch(data)))!;

function rig() {
  const clock = new FakeClock();
  const flushed: { data: readonly EngineMarketData[]; timing?: BatcherTiming }[] = [];
  const batcher = new MarketBatcher(
    { now: () => clock.nowMs, setTimer: clock.setTimer, clearTimer: clock.clearTimer },
    (items, timing) => {
      const data = decodeMarketBatch(joinMarketItems(items))!;
      flushed.push(timing === undefined ? { data } : { data, timing });
    },
  );
  return { clock, flushed, batcher };
}

describe("시세 배처", () => {
  test("한가한 첫 프레임은 타이머 없이 즉시 나가고, 같은 묶음 안 중복 호가는 마지막 것만 남긴다", () => {
    const r = rig();
    r.batcher.push(refsOf([book("005930", 1), program("005930"), book("005930", 2)]));
    expect(r.clock.pending).toBe(0);
    expect(r.flushed).toHaveLength(1);
    expect(r.flushed[0]!.data.map((item) => (item.type === "book" ? `${item.symbol}@${item.state.atMs}` : item.type))).toEqual(["program", "005930@2"]);
  });

  test("직전 전송 뒤 창(4ms) 안에 온 프레임은 모아 창 끝에 보내고 호가는 마지막 값만 남긴다", () => {
    const r = rig();
    r.batcher.push(refsOf([book("005930", 1)]), { t1: 10, t2: 11 });
    expect(r.flushed).toHaveLength(1);
    r.clock.advance(1);
    r.batcher.push(refsOf([book("005930", 2), program("005930")]), { t1: 12, t2: 13 });
    r.clock.advance(1);
    r.batcher.push(refsOf([book("005930", 3), book("000660", 4)]), { t1: 14, t2: 15 });
    expect(r.flushed).toHaveLength(1);
    r.clock.advance(MARKET_COALESCE_MS - 3);
    expect(r.flushed).toHaveLength(1);
    r.clock.advance(1);
    expect(r.flushed).toHaveLength(2);
    expect(r.flushed[1]!.data.map((item) => (item.type === "book" ? `${item.symbol}@${item.state.atMs}` : item.type))).toEqual(["program", "005930@3", "000660@4"]);
    expect(r.flushed[1]!.timing).toEqual({ t1: 12, t2: 15 });
  });

  test("창이 지난 뒤 온 프레임은 다시 한가한 첫 프레임으로 즉시 나간다", () => {
    const r = rig();
    r.batcher.push(refsOf([book("005930", 1)]));
    r.clock.advance(MARKET_COALESCE_MS);
    r.batcher.push(refsOf([book("005930", 2)]));
    expect(r.clock.pending).toBe(0);
    expect(r.flushed.map((entry) => entry.data.length)).toEqual([1, 1]);
  });

  test("clear하면 모으던 시세를 버리고 타이머도 치우며 다음 시세는 즉시 나간다", () => {
    const r = rig();
    r.batcher.push(refsOf([book("005930", 1)]));
    r.clock.advance(1);
    r.batcher.push(refsOf([program("005930")]));
    expect(r.clock.pending).toBe(1);
    r.batcher.clear();
    expect(r.clock.pending).toBe(0);
    r.clock.advance(1);
    expect(r.flushed).toHaveLength(1);
    r.batcher.push(refsOf([program("000660")]));
    expect(r.flushed).toHaveLength(2);
  });

  test("같은 종목의 quote는 최신 값만 남기고 book과 충돌하지 않는다", () => {
    const r = rig();
    r.batcher.push(refsOf([book("005930", 1), quote("005930", 1, 70_100), quote("005930", 2, 70_200)]));
    expect(r.flushed).toHaveLength(1);
    expect(r.flushed[0]!.data.map((item) => (item.type === "book" ? `book@${item.state.atMs}` : item.type === "quote" ? `quote@${item.state.price}` : item.type))).toEqual([
      "book@1",
      "quote@70200",
    ]);
    r.clock.advance(1);
    r.batcher.push(refsOf([book("005930", 3), quote("005930", 3, 70_300)]));
    r.clock.advance(1);
    r.batcher.push(refsOf([quote("005930", 4, 70_400), quote("000660", 4, 200_000)]));
    r.clock.advance(MARKET_COALESCE_MS - 2);
    expect(r.flushed).toHaveLength(2);
    expect(
      r.flushed[1]!.data.map((item) =>
        item.type === "book" ? `book:${item.symbol}@${item.state.atMs}` : item.type === "quote" ? `quote:${item.symbol}@${item.state.price}` : item.type,
      ),
    ).toEqual(["book:005930@3", "quote:005930@70400", "quote:000660@200000"]);
  });
});
