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
