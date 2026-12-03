import { describe, expect, test, vi } from "vitest";
import type { ExpectedHistoryDay } from "../api/generated/ExpectedHistoryDay";
import type { ServerMessage } from "../api/generated/ServerMessage";
import type { ViState } from "../api/generated/ViState";
import { type Connect, MarketSocket, type TransportEvents } from "../api/socket";
import {
  activeCallAuction,
  ExpectedHistoryStore,
  kstDayOf,
  MAX_CALL_AUCTION_POINTS,
  MAX_VI_POINTS,
} from "./expectedHistory";
import { ViBook } from "./viBook";

const SAMSUNG = "005930";
const kstUnix = (date: string, clock: string): number =>
  Math.floor(Date.parse(`${date}T${clock}+09:00`) / 1000);

const DAY1 = "2026-11-24";
const OPEN_START = kstUnix(DAY1, "08:30:00");
const VI_1 = kstUnix(DAY1, "09:30:00");
const VI_2 = kstUnix(DAY1, "10:15:00");
const HELLO: ServerMessage = {
  type: "hello",
  protocol: 1,
  serverTime: VI_1,
  status: { realtime: "live", since: VI_1, backfilling: false },
};

const viState = (symbol: string, patch: Partial<ViState> = {}): ViState => ({
  symbol,
  market: "krx",
  active: true,
  direction: "up",
  triggerPrice: 77_000,
  base: 70_000,
  triggeredAt: VI_1,
  releasedAt: null,
  ...patch,
});

function setup(dayResponse?: ExpectedHistoryDay) {
  const links: TransportEvents[] = [];
  const connect: Connect = (_url, on) => {
    links.push(on);
    return { send: () => undefined, close: () => undefined };
  };
  const socket = new MarketSocket({ url: () => "ws://test/api/ws", connect });
  const book = new ViBook(socket);
  const fetcher = vi.fn(async (): Promise<ExpectedHistoryDay> => (
    dayResponse ?? { symbol: SAMSUNG, day: DAY1, asOf: VI_1, sessions: [] }
  ));
  const store = new ExpectedHistoryStore(socket, book, fetcher);
  socket.start();
  const receive = (...messages: ServerMessage[]) => {
    for (const message of messages) links.at(-1)!.message(JSON.stringify(message));
  };
  return { socket, store, fetcher, receive };
}

describe("activeCallAuction", () => {
  test("KRX opening call auction starts at 08:30 while combined starts at 08:50", () => {
    const t0829 = kstUnix(DAY1, "08:29:59");
    const t0830 = kstUnix(DAY1, "08:30:00");
    const t0845 = kstUnix(DAY1, "08:45:00");
    const t0850 = kstUnix(DAY1, "08:50:00");

    expect(activeCallAuction(t0829, "krx", true)).toBeNull();
    expect(activeCallAuction(t0830, "krx", true)?.kind).toBe("opening");
    expect(activeCallAuction(t0845, "krx", true)?.kind).toBe("opening");
    expect(activeCallAuction(t0845, "combined", true)).toBeNull();
    expect(activeCallAuction(t0845, "combined", false)).toBeNull();
    const combinedOpening = activeCallAuction(t0850, "combined", true);
    expect(combinedOpening?.kind).toBe("opening");
    expect(combinedOpening?.startSecond).toBe(8 * 3600 + 50 * 60);
    expect(activeCallAuction(t0830, "krx", true)?.startSecond).toBe(8 * 3600 + 30 * 60);
    expect(activeCallAuction(t0850, "nxt", true)).toBeNull();
  });
});

describe("ExpectedHistoryStore", () => {
  test("buckets same-second updates, preserves 1800 call-auction points, and merges HTTP backfill with live tail", async () => {
    const { store, fetcher } = setup({
      symbol: SAMSUNG,
      day: DAY1,
      asOf: OPEN_START + 600,
      sessions: [
        {
          id: `${SAMSUNG}:krx:${DAY1}:opening`,
          symbol: SAMSUNG,
          market: "krx",
          kind: "opening",
          vi: null,
          startedAt: OPEN_START,
          endedAt: null,
          outcome: null,
          points: [
            { t: OPEN_START + 5, price: 70_100, qty: 120 },
            { t: OPEN_START + 300, price: 70_400, qty: 340 },
          ],
        },
      ],
    });

    store.recordCallAuction(SAMSUNG, "opening", { price: 70_600, qty: 500 }, OPEN_START + 610);
    store.recordCallAuction(SAMSUNG, "opening", { price: 70_650, qty: 520 }, OPEN_START + 610);

    await store.hydrate(SAMSUNG, "krx");
    expect(fetcher).toHaveBeenCalledWith(SAMSUNG, "krx", expect.any(AbortSignal));

    const day = kstDayOf(OPEN_START);
    expect(store.getCallAuction(SAMSUNG, "krx", day, "opening")).toEqual([
      { t: OPEN_START + 5, price: 70_100, qty: 120 },
      { t: OPEN_START + 300, price: 70_400, qty: 340 },
      { t: OPEN_START + 610, price: 70_650, qty: 520 },
    ]);

    for (let sec = 0; sec < MAX_CALL_AUCTION_POINTS; sec++) {
      store.recordCallAuction("000660", "opening", { price: 71_000 + sec, qty: 100 + sec }, OPEN_START + sec);
    }
    expect(store.getCallAuction("000660", "krx", day, "opening")).toHaveLength(MAX_CALL_AUCTION_POINTS);
  });

  test("preserves multiple VI sessions on the same day without overwriting the first", async () => {
    const { store, receive } = setup();
    receive(HELLO, { type: "vi_update", state: viState(SAMSUNG, { triggeredAt: VI_1 }) });
    store.record(SAMSUNG, "krx", VI_1, { price: 77_100, qty: 200 }, VI_1 + 5);
    receive({ type: "vi_update", state: viState(SAMSUNG, { active: false, triggeredAt: VI_1, releasedAt: VI_1 + 130 }) });

    receive({ type: "vi_update", state: viState(SAMSUNG, { active: true, triggeredAt: VI_2 }) });
    for (let sec = 0; sec < MAX_VI_POINTS + 15; sec++) {
      store.record(SAMSUNG, "krx", VI_2, { price: 79_000 + sec * 10, qty: 50 + sec }, VI_2 + sec);
    }

    expect(store.get(SAMSUNG, "krx", VI_1)).toEqual([{ t: VI_1 + 5, price: 77_100, qty: 200 }]);
    expect(store.get(SAMSUNG, "krx", VI_2)).toHaveLength(MAX_VI_POINTS);
    expect(store.sessionsFor(SAMSUNG)).toHaveLength(2);
  });

  test("clears stored sessions when public VI route emits vi_reset", () => {
    const { socket, store } = setup();
    let emitVi: ((event: Parameters<Parameters<typeof socket.onVi>[0]>[0]) => void) | null = null;
    socket.routeVi({
      subscribe: (emit) => {
        emitVi = emit;
        return () => {
          emitVi = null;
        };
      },
    });
    store.record(SAMSUNG, "krx", VI_1, { price: 77_100, qty: 200 }, VI_1 + 5);
    expect(store.get(SAMSUNG, "krx", VI_1)).toHaveLength(1);

    emitVi!({ type: "vi_reset" });
    expect(store.get(SAMSUNG, "krx", VI_1)).toEqual([]);
    expect(store.sessionsFor(SAMSUNG)).toEqual([]);
  });

  test("empty vi_snapshot preserves active call auction and prior ended VI while marking missing active VI inactive and notifying listeners", () => {
    const { store, receive } = setup();
    const listener = vi.fn();
    store.subscribe(SAMSUNG, listener);

    store.recordCallAuction(SAMSUNG, "opening", { price: 70_500, qty: 300 }, OPEN_START + 60);
    receive(HELLO, { type: "vi_update", state: viState(SAMSUNG, { triggeredAt: VI_1 }) });
    store.record(SAMSUNG, "krx", VI_1, { price: 77_100, qty: 200 }, VI_1 + 5);
    receive({ type: "vi_update", state: viState(SAMSUNG, { active: false, triggeredAt: VI_1, releasedAt: VI_1 + 120 }) });
    receive({ type: "vi_update", state: viState(SAMSUNG, { active: true, triggeredAt: VI_2 }) });
    store.record(SAMSUNG, "krx", VI_2, { price: 78_200, qty: 250 }, VI_2 + 5);
    listener.mockClear();

    receive({ type: "vi_snapshot", states: [] });

    expect(store.getCallAuction(SAMSUNG, "krx", kstDayOf(OPEN_START), "opening")).toEqual([
      { t: OPEN_START + 60, price: 70_500, qty: 300 },
    ]);
    expect(store.get(SAMSUNG, "krx", VI_1)).toEqual([{ t: VI_1 + 5, price: 77_100, qty: 200 }]);
    expect(store.get(SAMSUNG, "krx", VI_2)).toEqual([{ t: VI_2 + 5, price: 78_200, qty: 250 }]);
    expect(store.sessionsFor(SAMSUNG).filter((s) => s.kind === "vi").every((s) => !s.active)).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  test("drops stale in-flight hydrate response after vi_reset and aborts its signal", async () => {
    let resolveFetch!: (day: ExpectedHistoryDay) => void;
    let capturedSignal: AbortSignal | undefined;
    const links: TransportEvents[] = [];
    const socket = new MarketSocket({
      url: () => "ws://test/api/ws",
      connect: (_url, on) => {
        links.push(on);
        return { send: () => undefined, close: () => undefined };
      },
    });
    const book = new ViBook(socket);
    const fetcher = vi.fn((_code: string, _venue: string, signal?: AbortSignal) => {
      capturedSignal = signal;
      return new Promise<ExpectedHistoryDay>((resolve) => {
        resolveFetch = resolve;
      });
    });
    const store = new ExpectedHistoryStore(socket, book, fetcher);
    let emitVi: ((event: Parameters<Parameters<typeof socket.onVi>[0]>[0]) => void) | null = null;
    socket.routeVi({
      subscribe: (emit) => {
        emitVi = emit;
        return () => {
          emitVi = null;
        };
      },
    });

    const pending = store.hydrate(SAMSUNG, "krx");
    expect(capturedSignal?.aborted).toBe(false);

    emitVi!({ type: "vi_reset" });
    expect(capturedSignal?.aborted).toBe(true);

    resolveFetch({
      symbol: SAMSUNG,
      day: DAY1,
      asOf: VI_1 + 10,
      sessions: [
        {
          id: `${SAMSUNG}:krx:${DAY1}:vi:${VI_1}`,
          symbol: SAMSUNG,
          market: "krx",
          kind: "vi",
          vi: null,
          startedAt: VI_1,
          endedAt: null,
          outcome: null,
          points: [{ t: VI_1 + 5, price: 77_300, qty: 200 }],
        },
      ],
    });
    await pending;

    expect(store.get(SAMSUNG, "krx", VI_1)).toEqual([]);
    expect(store.sessionsFor(SAMSUNG)).toEqual([]);
  });

  test("rejects out-of-window call auction timestamps and prevents fake nxt_after tap for non-NXT stocks", () => {
    const { socket, store, receive } = setup();
    const stop = socket.subscribeFeed({ symbol: SAMSUNG, kind: "book", venue: "combined" }, () => undefined);
    receive(HELLO);

    const t085959 = kstUnix(DAY1, "08:59:59");
    const t152010 = kstUnix(DAY1, "15:20:10");
    const t153100 = kstUnix(DAY1, "15:31:00");

    store.recordCallAuction(SAMSUNG, "closing", { price: 70_100, qty: 100 }, t085959);
    expect(store.getCallAuction(SAMSUNG, "krx", kstDayOf(t152010), "closing")).toEqual([]);
    store.recordCallAuction(SAMSUNG, "closing", { price: 71_000, qty: 200 }, t152010);
    expect(store.getCallAuction(SAMSUNG, "krx", kstDayOf(t152010), "closing")).toEqual([
      { t: t152010, price: 71_000, qty: 200 },
    ]);

    store.setNxtEnabled(SAMSUNG, false);
    receive({
      type: "feed_book",
      sub: "s1",
      book: { t: t153100, asks: [], bids: [], totalAskQty: 0, totalBidQty: 0, expected: { price: 71_200, qty: 50 } },
    });
    expect(store.getCallAuction(SAMSUNG, "nxt", kstDayOf(t153100), "nxt_after")).toEqual([]);

    store.setNxtEnabled(SAMSUNG, true);
    receive({
      type: "feed_book",
      sub: "s1",
      book: { t: t153100, asks: [], bids: [], totalAskQty: 0, totalBidQty: 0, expected: { price: 71_200, qty: 50 } },
    });
    expect(store.getCallAuction(SAMSUNG, "nxt", kstDayOf(t153100), "nxt_after")).toEqual([
      { t: t153100, price: 71_200, qty: 50 },
    ]);
    stop();
  });
});
