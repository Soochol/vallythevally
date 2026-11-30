import { afterEach, expect, test, vi } from "vitest";
import type { WhaleSocketEvent } from "../api/socket";
import { WhaleBook } from "./whaleBook";

afterEach(() => {
  vi.unstubAllGlobals();
});

test("WhaleBook은 한 프레임에 여러 체결이 들어와도 구독자 알림을 한 번으로 합친다", () => {
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    frames.push(cb);
    return frames.length;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});

  const stream = { emit: null as ((event: WhaleSocketEvent) => void) | null };
  const book = new WhaleBook({
    subscribeWhales: (cb) => {
      stream.emit = cb;
      return () => {
        stream.emit = null;
      };
    },
  });

  const listener = vi.fn();
  const unsub = book.subscribe(listener);

  for (let i = 1; i <= 20; i++) {
    stream.emit?.({
      type: "whale_tick",
      watchedCount: 10,
      event: { id: i, at: 1_764_205_200 + i, symbol: "005930", side: "buy", price: 78_000, quantity: 1_500, amountWon: 117_000_000 },
      summary: { symbol: "005930", buyCount: i, sellCount: 0, buyWon: i * 117_000_000, sellWon: 0, netWon: i * 117_000_000, lastPrice: 78_000, lastAt: 1_764_205_200 + i },
    });
  }

  expect(frames).toHaveLength(1);
  expect(listener).toHaveBeenCalledTimes(0);

  frames.shift()!(16);
  expect(listener).toHaveBeenCalledTimes(1);
  expect(book.getSnapshot().events).toHaveLength(20);
  expect(book.getSnapshot().events[0]!.id).toBe(20);
  expect(book.getSnapshot().events[19]!.id).toBe(1);

  unsub();
});

test("WhaleBook은 rAF 전까지 노출된 snapshot.summaries를 변이하지 않고 flushPending에서 새 Map으로 병합한다", () => {
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    frames.push(cb);
    return frames.length;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});

  const stream = { emit: null as ((event: WhaleSocketEvent) => void) | null };
  const book = new WhaleBook({
    subscribeWhales: (cb) => {
      stream.emit = cb;
      return () => {
        stream.emit = null;
      };
    },
  });

  const listener = vi.fn();
  const unsub = book.subscribe(listener);

  stream.emit?.({
    type: "whale_snapshot",
    watchedCount: 5,
    events: [],
    summaries: [
      { symbol: "005930", buyCount: 1, sellCount: 0, buyWon: 100_000_000, sellWon: 0, netWon: 100_000_000, lastPrice: 78_000, lastAt: 1_764_205_100 },
    ],
  });

  const beforeTick = book.getSnapshot();
  expect(beforeTick.summaries.get("005930")?.buyCount).toBe(1);
  expect(beforeTick.summaries.has("000660")).toBe(false);

  stream.emit?.({
    type: "whale_tick",
    watchedCount: 6,
    event: { id: 2, at: 1_764_205_201, symbol: "005930", side: "buy", price: 78_100, quantity: 2_000, amountWon: 156_200_000 },
    summary: { symbol: "005930", buyCount: 2, sellCount: 0, buyWon: 256_200_000, sellWon: 0, netWon: 256_200_000, lastPrice: 78_100, lastAt: 1_764_205_201 },
  });
  stream.emit?.({
    type: "whale_tick",
    watchedCount: 7,
    event: { id: 3, at: 1_764_205_202, symbol: "000660", side: "sell", price: 200_000, quantity: 600, amountWon: 120_000_000 },
    summary: { symbol: "000660", buyCount: 0, sellCount: 1, buyWon: 0, sellWon: 120_000_000, netWon: -120_000_000, lastPrice: 200_000, lastAt: 1_764_205_202 },
  });

  expect(beforeTick.summaries.get("005930")?.buyCount).toBe(1);
  expect(beforeTick.summaries.has("000660")).toBe(false);
  expect(book.getSnapshot()).toBe(beforeTick);
  expect(frames).toHaveLength(1);

  frames.shift()!(16);
  const afterTick = book.getSnapshot();
  expect(afterTick).not.toBe(beforeTick);
  expect(afterTick.summaries).not.toBe(beforeTick.summaries);
  expect(beforeTick.summaries.get("005930")?.buyCount).toBe(1);
  expect(beforeTick.summaries.has("000660")).toBe(false);
  expect(afterTick.summaries.get("005930")?.buyCount).toBe(2);
  expect(afterTick.summaries.get("000660")?.sellCount).toBe(1);
  expect(afterTick.watchedCount).toBe(7);

  unsub();
});
