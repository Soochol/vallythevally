import { afterEach, expect, test, vi } from "vitest";
import type { WhaleSocketEvent } from "../api/socket";
import { createWhaleClearCutoff, isWhaleEventAfterCutoff } from "../features/whale/whaleModel";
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
      summary: { symbol: "005930", buyCount: i, sellCount: 0, buyWon: i * 117_000_000, sellWon: 0, netWon: i * 117_000_000, maxBuyWon: 117_000_000, maxSellWon: 0, lastPrice: 78_000, lastAt: 1_764_205_200 + i },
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
      { symbol: "005930", buyCount: 1, sellCount: 0, buyWon: 100_000_000, sellWon: 0, netWon: 100_000_000, maxBuyWon: 100_000_000, maxSellWon: 0, lastPrice: 78_000, lastAt: 1_764_205_100 },
    ],
  });

  const beforeTick = book.getSnapshot();
  expect(beforeTick.summaries.get("005930")?.buyCount).toBe(1);
  expect(beforeTick.summaries.has("000660")).toBe(false);

  stream.emit?.({
    type: "whale_tick",
    watchedCount: 6,
    event: { id: 2, at: 1_764_205_201, symbol: "005930", side: "buy", price: 78_100, quantity: 2_000, amountWon: 156_200_000 },
    summary: { symbol: "005930", buyCount: 2, sellCount: 0, buyWon: 256_200_000, sellWon: 0, netWon: 256_200_000, maxBuyWon: 156_200_000, maxSellWon: 0, lastPrice: 78_100, lastAt: 1_764_205_201 },
  });
  stream.emit?.({
    type: "whale_tick",
    watchedCount: 7,
    event: { id: 3, at: 1_764_205_202, symbol: "000660", side: "sell", price: 200_000, quantity: 600, amountWon: 120_000_000 },
    summary: { symbol: "000660", buyCount: 0, sellCount: 1, buyWon: 0, sellWon: 120_000_000, netWon: -120_000_000, maxBuyWon: 0, maxSellWon: 120_000_000, lastPrice: 200_000, lastAt: 1_764_205_202 },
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

test("WhaleBook은 1천만 실시간 틱 2000건 유입 뒤에도 장 초반 1억+ 체결을 계층 보존하고 세션 내 스냅샷에서는 epoch을 유지한다", () => {
  const stream = { emit: null as ((event: WhaleSocketEvent) => void) | null };
  const book = new WhaleBook({
    subscribeWhales: (cb) => {
      stream.emit = cb;
      return () => {
        stream.emit = null;
      };
    },
  });
  const unsub = book.subscribe(() => {});

  const initialEpoch = book.getSnapshot().epoch;
  stream.emit?.({
    type: "whale_snapshot",
    watchedCount: 100,
    events: [
      { id: 1, at: 1_764_205_000, symbol: "005930", side: "buy", price: 78_000, quantity: 3_000, amountWon: 234_000_000 },
    ],
    summaries: [
      { symbol: "005930", buyCount: 1, sellCount: 0, buyWon: 234_000_000, sellWon: 0, netWon: 234_000_000, maxBuyWon: 234_000_000, maxSellWon: 0, lastPrice: 78_000, lastAt: 1_764_205_000 },
    ],
  });
  expect(book.getSnapshot().epoch).toBe(initialEpoch);

  stream.emit?.({
    type: "whale_snapshot",
    watchedCount: 150,
    events: [
      { id: 1, at: 1_764_205_000, symbol: "005930", side: "buy", price: 78_000, quantity: 3_000, amountWon: 234_000_000 },
    ],
    summaries: [
      { symbol: "005930", buyCount: 1, sellCount: 0, buyWon: 234_000_000, sellWon: 0, netWon: 234_000_000, maxBuyWon: 234_000_000, maxSellWon: 0, lastPrice: 78_000, lastAt: 1_764_205_000 },
    ],
  });
  expect(book.getSnapshot().epoch).toBe(initialEpoch);

  for (let i = 2; i <= 2_101; i++) {
    stream.emit?.({
      type: "whale_tick",
      watchedCount: 100,
      event: { id: i, at: 1_764_205_000 + i, symbol: "000660", side: "buy", price: 100_000, quantity: 150, amountWon: 15_000_000 },
      summary: { symbol: "000660", buyCount: i - 1, sellCount: 0, buyWon: (i - 1) * 15_000_000, sellWon: 0, netWon: (i - 1) * 15_000_000, maxBuyWon: 15_000_000, maxSellWon: 0, lastPrice: 100_000, lastAt: 1_764_205_000 + i },
    });
  }

  const snap = book.getSnapshot();
  expect(snap.events).toHaveLength(2_000);
  expect(snap.events.some((ev) => ev.id === 1 && ev.amountWon === 234_000_000)).toBe(true);
  expect(snap.events[0]!.id).toBe(2_101);

  stream.emit?.({
    type: "whale_snapshot",
    watchedCount: 100,
    events: [
      { id: 1, at: 1_764_208_000, symbol: "005930", side: "buy", price: 79_000, quantity: 2_000, amountWon: 158_000_000 },
    ],
    summaries: [
      { symbol: "005930", buyCount: 1, sellCount: 0, buyWon: 158_000_000, sellWon: 0, netWon: 158_000_000, maxBuyWon: 158_000_000, maxSellWon: 0, lastPrice: 79_000, lastAt: 1_764_208_000 },
    ],
  });
  expect(book.getSnapshot().epoch).toBe(initialEpoch + 1);

  stream.emit?.({
    type: "whale_snapshot",
    watchedCount: 100,
    events: [],
    summaries: [],
  });
  expect(book.getSnapshot().epoch).toBe(initialEpoch + 2);

  unsub();
});

test("로컬→수집기 승격으로 ID가 커지거나 재시작 후 snapMaxId>=maxEventId여도 epoch을 올려 비우기된 동일 초 체결 부활을 막는다", () => {
  const stream = { emit: null as ((event: WhaleSocketEvent) => void) | null };
  const book = new WhaleBook({
    subscribeWhales: (cb) => {
      stream.emit = cb;
      return () => {
        stream.emit = null;
      };
    },
  });
  const unsub = book.subscribe(() => {});

  const t = 1_764_205_200;
  stream.emit?.({
    type: "whale_snapshot",
    watchedCount: 5,
    events: [
      { id: 1, at: t, symbol: "005930", side: "buy", price: 75_000, quantity: 1_000, amountWon: 75_000_000 },
    ],
    summaries: [
      { symbol: "005930", buyCount: 1, sellCount: 0, buyWon: 75_000_000, sellWon: 0, netWon: 75_000_000, maxBuyWon: 75_000_000, maxSellWon: 0, lastPrice: 75_000, lastAt: t },
    ],
  });
  const snapBeforeClear = book.getSnapshot();
  const cutoff = createWhaleClearCutoff(snapBeforeClear.events, snapBeforeClear.summaries, snapBeforeClear.epoch);
  expect(cutoff).not.toBeNull();

  stream.emit?.({
    type: "whale_snapshot",
    watchedCount: 100,
    events: [
      { id: 3, at: t, symbol: "005930", side: "buy", price: 75_000, quantity: 1_000, amountWon: 75_000_000 },
      { id: 2, at: t - 10, symbol: "000660", side: "sell", price: 200_000, quantity: 200, amountWon: 40_000_000 },
    ],
    summaries: [
      { symbol: "005930", buyCount: 1, sellCount: 0, buyWon: 75_000_000, sellWon: 0, netWon: 75_000_000, maxBuyWon: 75_000_000, maxSellWon: 0, lastPrice: 75_000, lastAt: t },
    ],
  });
  const afterPromote = book.getSnapshot();
  expect(afterPromote.epoch).toBe(snapBeforeClear.epoch + 1);
  expect(afterPromote.events.filter((ev) => isWhaleEventAfterCutoff(ev, afterPromote.epoch, cutoff))).toEqual([]);

  const cutoff2 = createWhaleClearCutoff(afterPromote.events, afterPromote.summaries, afterPromote.epoch);
  stream.emit?.({
    type: "whale_snapshot",
    watchedCount: 100,
    events: [
      { id: 4, at: t, symbol: "005930", side: "buy", price: 75_000, quantity: 1_000, amountWon: 75_000_000 },
      { id: 3, at: t - 5, symbol: "035420", side: "buy", price: 250_000, quantity: 100, amountWon: 25_000_000 },
      { id: 2, at: t - 10, symbol: "000660", side: "sell", price: 200_000, quantity: 200, amountWon: 40_000_000 },
    ],
    summaries: [
      { symbol: "005930", buyCount: 1, sellCount: 0, buyWon: 75_000_000, sellWon: 0, netWon: 75_000_000, maxBuyWon: 75_000_000, maxSellWon: 0, lastPrice: 75_000, lastAt: t },
    ],
  });
  const afterRestart = book.getSnapshot();
  expect(afterRestart.epoch).toBe(afterPromote.epoch + 1);
  expect(afterRestart.events.filter((ev) => isWhaleEventAfterCutoff(ev, afterRestart.epoch, cutoff2))).toEqual([]);

  unsub();
});
