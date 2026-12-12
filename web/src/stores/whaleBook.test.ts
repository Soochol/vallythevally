import { afterEach, expect, test, vi } from "vitest";
import type { ClientMessage } from "../api/generated/ClientMessage";
import type { ServerMessage } from "../api/generated/ServerMessage";
import { MarketSocket, type TransportEvents, type WhaleSocketEvent } from "../feed/marketSocket";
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

test("WhaleBook은 뒤섞인 순서의 whale_tick을 (at desc, id desc)로 병합하고 중복 id를 제거한다", () => {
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

  const makeSummary = (at: number) => ({
    symbol: "005930",
    buyCount: 1,
    sellCount: 0,
    buyWon: 150_000_000,
    sellWon: 0,
    netWon: 150_000_000,
    maxBuyWon: 150_000_000,
    maxSellWon: 0,
    lastPrice: 78_000,
    lastAt: at,
  });

  stream.emit?.({
    type: "whale_snapshot",
    watchedCount: 2_731,
    events: [
      { id: 5, at: 1_764_205_100, symbol: "005930", side: "buy", price: 78_000, quantity: 2_000, amountWon: 156_000_000 },
      { id: 10, at: 1_764_205_200, symbol: "005930", side: "buy", price: 78_000, quantity: 2_000, amountWon: 156_000_000 },
    ],
    summaries: [makeSummary(1_764_205_200)],
  });

  expect(book.getSnapshot().events.map((ev) => ev.id)).toEqual([10, 5]);

  const ticks = [
    { id: 11, at: 1_764_205_150 },
    { id: 10, at: 1_764_205_200 },
    { id: 9, at: 1_764_205_150 },
    { id: 13, at: 1_764_205_210 },
    { id: 12, at: 1_764_205_150 },
  ];
  for (const tick of ticks) {
    stream.emit?.({
      type: "whale_tick",
      watchedCount: 2_731,
      event: { id: tick.id, at: tick.at, symbol: "005930", side: "buy", price: 78_000, quantity: 2_000, amountWon: 156_000_000 },
      summary: makeSummary(tick.at),
    });
  }

  expect(book.getSnapshot().events.map((ev) => ev.id)).toEqual([13, 10, 12, 11, 9, 5]);
  unsub();
});

test("WhaleBook은 whale_unavailable 사유별 가용성 전이를 처리하고 interrupted에서는 기존 행을 유지한다", () => {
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
  const unsub = book.subscribe(() => {});

  expect(book.getSnapshot().initialized).toBe(false);
  expect(book.getSnapshot().availability).toBe("ready");

  stream.emit?.({ type: "whale_unavailable", reason: "signed_out" });
  expect(book.getSnapshot()).toMatchObject({ initialized: true, availability: "signed_out", watchedCount: 0 });

  stream.emit?.({
    type: "whale_snapshot",
    watchedCount: 2_731,
    events: [
      { id: 1, at: 1_764_205_200, symbol: "005930", side: "buy", price: 78_000, quantity: 2_000, amountWon: 156_000_000 },
    ],
    summaries: [
      { symbol: "005930", buyCount: 1, sellCount: 0, buyWon: 156_000_000, sellWon: 0, netWon: 156_000_000, maxBuyWon: 156_000_000, maxSellWon: 0, lastPrice: 78_000, lastAt: 1_764_205_200 },
    ],
  });
  expect(book.getSnapshot()).toMatchObject({ initialized: true, availability: "ready", watchedCount: 2_731 });

  stream.emit?.({
    type: "whale_tick",
    watchedCount: 2_731,
    event: { id: 2, at: 1_764_205_210, symbol: "000660", side: "sell", price: 200_000, quantity: 1_000, amountWon: 200_000_000 },
    summary: { symbol: "000660", buyCount: 0, sellCount: 1, buyWon: 0, sellWon: 200_000_000, netWon: -200_000_000, maxBuyWon: 0, maxSellWon: 200_000_000, lastPrice: 200_000, lastAt: 1_764_205_210 },
  });
  stream.emit?.({ type: "whale_unavailable", reason: "interrupted" });
  expect(book.getSnapshot().availability).toBe("interrupted");
  expect(book.getSnapshot().events.map((ev) => ev.id)).toEqual([2, 1]);
  expect(book.getSnapshot().watchedCount).toBe(2_731);

  stream.emit?.({ type: "whale_restored" });
  expect(book.getSnapshot().availability).toBe("ready");
  expect(book.getSnapshot().events.map((ev) => ev.id)).toEqual([2, 1]);

  stream.emit?.({ type: "whale_unavailable", reason: "no_source" });
  expect(book.getSnapshot()).toMatchObject({ initialized: true, availability: "no_source", watchedCount: 0 });
  expect(book.getSnapshot().events).toEqual([]);
  expect(book.getSnapshot().summaries.size).toBe(0);

  unsub();
});

test("MarketSocket.routeWhales와 무소켓 공개 모드는 경로 부재 시 whale_unavailable을 내고 경로 장착 시 허브 이벤트를 전달한다", () => {
  const sent: ClientMessage[] = [];
  const server: { events: TransportEvents | null } = { events: null };
  const socket = new MarketSocket({
    url: () => "ws://test/api/ws",
    connect: (_url, on) => {
      server.events = on;
      return {
        send: (text) => { sent.push(JSON.parse(text) as ClientMessage); },
        close: () => {},
      };
    },
  });
  const book = new WhaleBook(socket);

  socket.serveWithoutSocket(1_795_000_000);
  const unsub = book.subscribe(() => {});
  expect(book.getSnapshot()).toMatchObject({ initialized: true, availability: "no_source" });
  expect(sent).toEqual([]);

  socket.routeWhales(null, "signed_out");
  expect(book.getSnapshot()).toMatchObject({ initialized: true, availability: "signed_out" });

  const route: { emit: ((event: WhaleSocketEvent) => void) | null } = { emit: null };
  let starts = 0;
  let stops = 0;
  socket.routeWhales({
    subscribe: (emit) => {
      starts += 1;
      route.emit = emit;
      return () => { stops += 1; };
    },
  });
  expect(starts).toBe(1);

  route.emit?.({
    type: "whale_snapshot",
    watchedCount: 2_731,
    events: [
      { id: 1, at: 1_764_205_200, symbol: "005930", side: "buy", price: 78_000, quantity: 2_000, amountWon: 156_000_000 },
    ],
    summaries: [],
  });
  expect(book.getSnapshot()).toMatchObject({ initialized: true, availability: "ready", watchedCount: 2_731 });
  expect(book.getSnapshot().events).toHaveLength(1);

  unsub();
  expect(stops).toBe(1);

  const unsub2 = book.subscribe(() => {});
  expect(starts).toBe(2);
  socket.routeWhales(null, "signed_out");
  expect(stops).toBe(2);
  expect(book.getSnapshot()).toMatchObject({ initialized: true, availability: "signed_out" });
  unsub2();

  socket.start();
  const hello: ServerMessage = { type: "hello", protocol: 1, serverTime: 1_000, status: { realtime: "live", since: 1_000, backfilling: false } };
  server.events?.message(JSON.stringify(hello));
  const localBook = new WhaleBook(socket);
  const unsubLocal = localBook.subscribe(() => {});
  expect(localBook.getSnapshot().initialized).toBe(false);
  expect(sent).toEqual([{ type: "subscribe_whales" }]);
  unsubLocal();
  expect(sent).toEqual([{ type: "subscribe_whales" }, { type: "unsubscribe_whales" }]);
});
