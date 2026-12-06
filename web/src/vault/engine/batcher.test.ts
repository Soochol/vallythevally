import { describe, expect, test } from "vitest";
import { MarketBatcher } from "./batcher";
import { FakeClock } from "./testkit";
import type { EngineMarketData } from "./types";

const book = (symbol: string, atMs: number): EngineMarketData => ({ type: "book", symbol, venue: "combined", state: { atMs, asks: [], bids: [], totalAskQuantity: 0, totalBidQuantity: 0, expected: null } });
const program = (symbol: string): EngineMarketData => ({ type: "program", symbol, rows: [] });

describe("시세 묶음", () => {
  test("첫 시세가 온 뒤 16ms에 한 번 보내고, 그 사이 같은 종목·거래소 호가는 마지막 것만 남긴다", () => {
    const clock = new FakeClock();
    const flushed: (readonly EngineMarketData[])[] = [];
    const batcher = new MarketBatcher(clock, (data) => flushed.push(data));
    batcher.push([book("005930", 1), program("005930")]);
    clock.advance(10);
    batcher.push([book("005930", 2), book("000660", 3)]);
    clock.advance(6);
    expect(flushed).toHaveLength(1);
    expect(flushed[0]!.map((item) => (item.type === "book" ? `${item.symbol}@${item.state.atMs}` : item.type))).toEqual(["program", "005930@2", "000660@3"]);
    clock.advance(100);
    expect(flushed).toHaveLength(1);
  });

  test("묶음이 끝나면 다음 시세로 새 16ms가 시작된다", () => {
    const clock = new FakeClock();
    const flushed: (readonly EngineMarketData[])[] = [];
    const batcher = new MarketBatcher(clock, (data) => flushed.push(data));
    batcher.push([book("005930", 1)]);
    clock.advance(16);
    batcher.push([book("005930", 2)]);
    clock.advance(16);
    expect(flushed.map((data) => data.length)).toEqual([1, 1]);
  });

  test("clear하면 보내지 않고 타이머도 치운다", () => {
    const clock = new FakeClock();
    const flushed: unknown[] = [];
    const batcher = new MarketBatcher(clock, (data) => flushed.push(data));
    batcher.push([program("005930")]);
    batcher.clear();
    expect(clock.pending).toBe(0);
    clock.advance(50);
    expect(flushed).toHaveLength(0);
  });
});
