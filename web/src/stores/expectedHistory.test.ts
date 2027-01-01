import { afterEach, describe, expect, test, vi } from "vitest";
import type { ExpectedHistoryDay } from "../api/generated/ExpectedHistoryDay";
import type { ServerMessage } from "../api/generated/ServerMessage";
import type { ViState } from "../api/generated/ViState";
import { ApiRequestError } from "../api/http";
import { type Connect, MarketSocket, type TransportEvents } from "../feed/marketSocket";
import {
  ExpectedHistoryStore,
  kstDayOf,
  MAX_CALL_AUCTION_POINTS,
  MAX_EXPECTED_POINTS,
  MAX_EXPECTED_SESSIONS,
  MAX_VI_POINTS,
} from "./expectedHistory";
import { callAuctionAt } from "../lib/callAuction";
import { WEEKDAY_CALENDAR } from "../lib/tradingCalendar";
import { useServerModeStore } from "../api/serverMode";
import { usePersistStore } from "./persist";
import { ViBook } from "./viBook";

const SAMSUNG = "005930";
const HYNIX = "000660";
const kstUnix = (date: string, clock: string): number =>
  Math.floor(Date.parse(`${date}T${clock}+09:00`) / 1000);

const DAY1 = "2026-11-24";
const DAY2 = "2026-11-25";
const OPEN_START = kstUnix(DAY1, "08:30:00");
const VI_1 = kstUnix(DAY1, "09:30:00");
const VI_2 = kstUnix(DAY1, "10:15:00");
const DAY2_0905 = kstUnix(DAY2, "09:05:00");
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
  return { socket, store, fetcher, receive, drop: () => links.at(-1)!.close(), connections: () => links.length };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("activeCallAuction", () => {
  test("KRX opening call auction starts at 08:30 while combined starts at 08:50", () => {
    const t0829 = kstUnix(DAY1, "08:29:59");
    const t0830 = kstUnix(DAY1, "08:30:00");
    const t0845 = kstUnix(DAY1, "08:45:00");
    const t0850 = kstUnix(DAY1, "08:50:00");

    expect(callAuctionAt(t0829, { venue: "krx", nxtEnabled: true, krxClosedAt: null, calendar: WEEKDAY_CALENDAR })).toBeNull();
    expect(callAuctionAt(t0830, { venue: "krx", nxtEnabled: true, krxClosedAt: null, calendar: WEEKDAY_CALENDAR })?.kind).toBe("opening");
    expect(callAuctionAt(t0845, { venue: "krx", nxtEnabled: true, krxClosedAt: null, calendar: WEEKDAY_CALENDAR })?.kind).toBe("opening");
    expect(callAuctionAt(t0845, { venue: "combined", nxtEnabled: true, krxClosedAt: null, calendar: WEEKDAY_CALENDAR })).toBeNull();
    expect(callAuctionAt(t0845, { venue: "combined", nxtEnabled: false, krxClosedAt: null, calendar: WEEKDAY_CALENDAR })).toBeNull();
    const combinedOpening = callAuctionAt(t0850, { venue: "combined", nxtEnabled: true, krxClosedAt: null, calendar: WEEKDAY_CALENDAR });
    expect(combinedOpening?.kind).toBe("opening");
    expect(combinedOpening?.startSecond).toBe(8 * 3600 + 50 * 60);
    expect(callAuctionAt(t0830, { venue: "krx", nxtEnabled: true, krxClosedAt: null, calendar: WEEKDAY_CALENDAR })?.startSecond).toBe(8 * 3600 + 30 * 60);
    expect(callAuctionAt(t0850, { venue: "nxt", nxtEnabled: true, krxClosedAt: null, calendar: WEEKDAY_CALENDAR })).toBeNull();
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
    const t153500 = kstUnix(DAY1, "15:35:00");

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
      book: { t: t153500, asks: [], bids: [], totalAskQty: 0, totalBidQty: 0, expected: { price: 71_200, qty: 50 } },
    });
    expect(store.getCallAuction(SAMSUNG, "nxt", kstDayOf(t153500), "nxt_after")).toEqual([]);

    store.setNxtEnabled(SAMSUNG, true);
    receive({
      type: "feed_book",
      sub: "s1",
      book: { t: t153500, asks: [], bids: [], totalAskQty: 0, totalBidQty: 0, expected: { price: 71_200, qty: 50 } },
    });
    expect(store.getCallAuction(SAMSUNG, "nxt", kstDayOf(t153500), "nxt_after")).toEqual([
      { t: t153500, price: 71_200, qty: 50 },
    ]);
    stop();
  });

  test("records unique VI points in order, caps at MAX_EXPECTED_POINTS, and ignores pre-trigger or stale timestamps", () => {
    const { store } = setup();
    store.record(SAMSUNG, "krx", VI_1, { price: 77_000, qty: 100 }, VI_1 - 1);
    expect(store.get(SAMSUNG, "krx", VI_1)).toEqual([]);

    store.record(SAMSUNG, "krx", VI_1, { price: 77_100, qty: 100 }, VI_1 + 5);
    store.record(SAMSUNG, "krx", VI_1, { price: 77_100, qty: 100 }, VI_1 + 6);
    store.record(SAMSUNG, "krx", VI_1, { price: 77_200, qty: 120 }, VI_1 + 4);
    expect(store.get(SAMSUNG, "krx", VI_1)).toEqual([{ t: VI_1 + 5, price: 77_100, qty: 100 }]);

    for (let i = 1; i <= MAX_EXPECTED_POINTS + 10; i++) {
      store.record(SAMSUNG, "krx", VI_1, { price: 77_100 + i * 100, qty: 100 + i }, VI_1 + 10 + i);
    }
    const series = store.get(SAMSUNG, "krx", VI_1);
    expect(series).toHaveLength(MAX_EXPECTED_POINTS);
    expect(series[0]).toEqual({ t: VI_1 + 21, price: 78_200, qty: 111 });
    expect(series.at(-1)).toEqual({
      t: VI_1 + 10 + MAX_EXPECTED_POINTS + 10,
      price: 77_100 + (MAX_EXPECTED_POINTS + 10) * 100,
      qty: 100 + MAX_EXPECTED_POINTS + 10,
    });
  });

  test("merges HTTP expected-history backfill with local points and survives reconnect", async () => {
    vi.useFakeTimers();
    const { store, receive, drop, connections } = setup({
      symbol: SAMSUNG,
      day: DAY1,
      asOf: VI_1 + 40,
      sessions: [
        {
          id: `${SAMSUNG}:krx:${DAY1}:vi:${VI_1}`,
          symbol: SAMSUNG,
          market: "krx",
          kind: "vi",
          vi: { direction: "up", staticOrDynamic: "static", triggerPrice: 77_000, base: 70_000 },
          startedAt: VI_1,
          endedAt: null,
          outcome: null,
          points: [
            { t: VI_1 + 5, price: 77_100, qty: 200 },
            { t: VI_1 + 20, price: 77_300, qty: 300 },
            { t: VI_1 + 30, price: 77_500, qty: 400 },
            { t: VI_1 + 40, price: 77_600, qty: 500 },
          ],
        },
      ],
    });
    const listener = vi.fn();
    store.subscribe(SAMSUNG, listener);

    receive(HELLO, { type: "vi_update", state: viState(SAMSUNG) });
    store.record(SAMSUNG, "krx", VI_1, { price: 77_500, qty: 400 }, VI_1 + 30);
    expect(listener).toHaveBeenCalledTimes(1);

    drop();
    expect(store.get(SAMSUNG, "krx", VI_1)).toEqual([{ t: VI_1 + 30, price: 77_500, qty: 400 }]);

    vi.advanceTimersByTime(1_000);
    expect(connections()).toBe(2);
    receive(HELLO, { type: "vi_snapshot", states: [viState(SAMSUNG)] });
    await store.hydrate(SAMSUNG, "krx");

    expect(store.get(SAMSUNG, "krx", VI_1)).toEqual([
      { t: VI_1 + 5, price: 77_100, qty: 200 },
      { t: VI_1 + 20, price: 77_300, qty: 300 },
      { t: VI_1 + 30, price: 77_500, qty: 400 },
      { t: VI_1 + 40, price: 77_600, qty: 500 },
    ]);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  test("clears prior-day sessions on KST day rollover and rejects stale prior-day call auction and VI frames", () => {
    const { store } = setup();
    store.record(SAMSUNG, "krx", VI_1, { price: 77_100, qty: 200 }, VI_1 + 5);
    store.record(HYNIX, "krx", DAY2_0905, { price: 201_000, qty: 100 }, DAY2_0905 + 5);
    expect(store.get(SAMSUNG, "krx", VI_1)).toEqual([]);
    expect(store.get(HYNIX, "krx", DAY2_0905)).toEqual([{ t: DAY2_0905 + 5, price: 201_000, qty: 100 }]);

    store.recordCallAuction(SAMSUNG, "opening", { price: 70_500, qty: 150 }, OPEN_START + 60);
    expect(store.getCallAuction(SAMSUNG, "krx", kstDayOf(OPEN_START), "opening")).toEqual([]);
    store.record(SAMSUNG, "krx", VI_1, { price: 77_200, qty: 300 }, VI_1 + 10);
    expect(store.get(SAMSUNG, "krx", VI_1)).toEqual([]);
  });

  test("evicts inactive sessions first when exceeding MAX_EXPECTED_SESSIONS", () => {
    const { store, receive } = setup();
    receive(HELLO, { type: "vi_update", state: viState(SAMSUNG) });
    store.record(SAMSUNG, "krx", VI_1, { price: 77_100, qty: 200 }, VI_1 + 1);

    for (let i = 0; i < MAX_EXPECTED_SESSIONS + 5; i++) {
      const code = String(100_000 + i);
      store.record(code, "krx", VI_1, { price: 10_000 + i, qty: 10 }, VI_1 + 2);
    }
    expect(store.get(SAMSUNG, "krx", VI_1)).toEqual([{ t: VI_1 + 1, price: 77_100, qty: 200 }]);
    expect(store.get("100000", "krx", VI_1)).toEqual([]);
  });

  test("captures burst feed_book expected updates synchronously via feed tap", () => {
    const { socket, store, receive } = setup();
    const stop = socket.subscribeFeed({ symbol: SAMSUNG, kind: "book", venue: "combined" }, () => undefined);
    receive(HELLO, { type: "vi_update", state: viState(SAMSUNG) });
    receive(
      { type: "feed_book", sub: "s1", book: { t: VI_1 + 5, asks: [], bids: [], totalAskQty: 0, totalBidQty: 0, expected: { price: 77_200, qty: 300 } } },
      { type: "feed_book", sub: "s1", book: { t: VI_1 + 10, asks: [], bids: [], totalAskQty: 0, totalBidQty: 0, expected: { price: 77_500, qty: 450 } } },
    );
    stop();
    expect(store.get(SAMSUNG, "krx", VI_1)).toEqual([
      { t: VI_1 + 5, price: 77_200, qty: 300 },
      { t: VI_1 + 10, price: 77_500, qty: 450 },
    ]);
  });

  test("in-flight hydrate does not resurrect VI active state after vi_update release or empty vi_snapshot", async () => {
    let resolveFirst!: (day: ExpectedHistoryDay) => void;
    let resolveSecond!: (day: ExpectedHistoryDay) => void;
    let call = 0;
    const links: TransportEvents[] = [];
    const socket = new MarketSocket({
      url: () => "ws://test/api/ws",
      connect: (_url, on) => {
        links.push(on);
        return { send: () => undefined, close: () => undefined };
      },
    });
    const book = new ViBook(socket);
    const fetcher = vi.fn(() => {
      call += 1;
      return new Promise<ExpectedHistoryDay>((resolve) => {
        if (call === 1) resolveFirst = resolve;
        else resolveSecond = resolve;
      });
    });
    const store = new ExpectedHistoryStore(socket, book, fetcher);
    socket.start();
    const receive = (...messages: ServerMessage[]) => {
      for (const message of messages) links.at(-1)!.message(JSON.stringify(message));
    };

    receive(HELLO, { type: "vi_update", state: viState(SAMSUNG, { triggeredAt: VI_1 }) });
    const pendingRelease = store.hydrate(SAMSUNG, "krx");
    receive({ type: "vi_update", state: viState(SAMSUNG, { active: false, triggeredAt: VI_1, releasedAt: VI_1 + 120 }) });
    resolveFirst({
      symbol: SAMSUNG,
      day: DAY1,
      asOf: VI_1 + 30,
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
          points: [{ t: VI_1 + 10, price: 77_300, qty: 200 }],
        },
      ],
    });
    await pendingRelease;

    const released = store.sessionsFor(SAMSUNG).find((s) => s.triggeredAt === VI_1)!;
    expect(released.active).toBe(false);
    expect(released.endedAt).toBe(VI_1 + 120);
    expect(released.points).toEqual([{ t: VI_1 + 10, price: 77_300, qty: 200 }]);

    receive({ type: "vi_update", state: viState(SAMSUNG, { active: true, triggeredAt: VI_2 }) });
    store.record(SAMSUNG, "krx", VI_2, { price: 78_100, qty: 100 }, VI_2 + 5);
    const pendingSnapshot = store.hydrate(SAMSUNG, "krx");
    receive({ type: "vi_snapshot", states: [] });
    resolveSecond({
      symbol: SAMSUNG,
      day: DAY1,
      asOf: VI_2 + 15,
      sessions: [
        {
          id: `${SAMSUNG}:krx:${DAY1}:vi:${VI_2}`,
          symbol: SAMSUNG,
          market: "krx",
          kind: "vi",
          vi: null,
          startedAt: VI_2,
          endedAt: null,
          outcome: null,
          points: [{ t: VI_2 + 10, price: 78_200, qty: 150 }],
        },
      ],
    });
    await pendingSnapshot;

    const cleared = store.sessionsFor(SAMSUNG).find((s) => s.triggeredAt === VI_2)!;
    expect(cleared.active).toBe(false);
  });

  test("setNxtEnabled(false) blocks nxt_after feed tap even on nxt venue", () => {
    const { socket, store, receive } = setup();
    const stop = socket.subscribeFeed({ symbol: SAMSUNG, kind: "book", venue: "nxt" }, () => undefined);
    receive(HELLO);
    store.setNxtEnabled(SAMSUNG, false);

    const t153100 = kstUnix(DAY1, "15:31:00");
    receive({
      type: "feed_book",
      sub: "s1",
      book: { t: t153100, asks: [], bids: [], totalAskQty: 0, totalBidQty: 0, expected: { price: 71_200, qty: 50 } },
    });
    expect(store.getCallAuction(SAMSUNG, "nxt", kstDayOf(t153100), "nxt_after")).toEqual([]);
    stop();
  });

  test("combined feed tap routes KRX closing call auction instead of hijacking into active NXT VI", () => {
    const { socket, store, receive } = setup();
    const stop = socket.subscribeFeed({ symbol: SAMSUNG, kind: "book", venue: "combined" }, () => undefined);
    const t152500 = kstUnix(DAY1, "15:25:00");
    const nxtViTrig = kstUnix(DAY1, "15:24:30");
    receive(HELLO, {
      type: "vi_update",
      state: viState(SAMSUNG, { market: "nxt", active: true, triggeredAt: nxtViTrig, releasedAt: null }),
    });
    receive({
      type: "feed_book",
      sub: "s1",
      book: { t: t152500, asks: [], bids: [], totalAskQty: 0, totalBidQty: 0, expected: { price: 70_800, qty: 250 } },
    });
    stop();

    expect(store.getCallAuction(SAMSUNG, "krx", kstDayOf(t152500), "closing")).toEqual([{ t: t152500, price: 70_800, qty: 250 }]);
    expect(store.get(SAMSUNG, "nxt", nxtViTrig)).toEqual([]);
  });

  test("records closing auction past 15:30, ignores NXT trades, stops on KRX fill, hydrates outcome, and clears on advanceDay/clear", () => {
    const { socket, store, receive } = setup();
    const stopBook = socket.subscribeFeed({ symbol: SAMSUNG, kind: "book", venue: "combined" }, () => undefined);
    const stopTrades = socket.subscribeFeed({ symbol: SAMSUNG, kind: "trades", venue: "combined" }, () => undefined);
    store.setNxtEnabled(SAMSUNG, true);
    const listener = vi.fn();
    const unsubscribe = store.subscribe(SAMSUNG, listener);
    receive(HELLO);

    const t153010 = kstUnix(DAY1, "15:30:10");
    const t153012 = kstUnix(DAY1, "15:30:12");
    const t153015 = kstUnix(DAY1, "15:30:15");
    const t153020 = kstUnix(DAY1, "15:30:20");
    const t153025 = kstUnix(DAY1, "15:30:25");
    const day1 = kstDayOf(t153010);

    receive({
      type: "feed_book",
      sub: "s1",
      book: { t: t153010, asks: [], bids: [], totalAskQty: 0, totalBidQty: 0, expected: { price: 71_300, qty: 400 } },
    });
    expect(store.isKrxCloseFilled(SAMSUNG, day1)).toBe(false);
    expect(store.getCallAuction(SAMSUNG, "krx", day1, "closing")).toEqual([{ t: t153010, price: 71_300, qty: 400 }]);

    receive({
      type: "feed_trades",
      sub: "s2",
      seq: 1,
      trades: [
        { t: t153012, price: 71_350, qty: 10, venue: "nxt", strength: 100 },
        { t: t153012, price: 71_350, qty: 10, venue: null, strength: 100 },
      ],
    });
    expect(store.isKrxCloseFilled(SAMSUNG, day1)).toBe(false);

    receive({
      type: "feed_book",
      sub: "s1",
      book: { t: t153015, asks: [], bids: [], totalAskQty: 0, totalBidQty: 0, expected: { price: 71_350, qty: 500 } },
    });
    expect(store.getCallAuction(SAMSUNG, "krx", day1, "closing")).toHaveLength(2);

    const callsBeforeFill = listener.mock.calls.length;
    receive({
      type: "feed_trades",
      sub: "s2",
      seq: 2,
      trades: [{ t: t153020, price: 71_400, qty: 1_000, venue: "krx", strength: 101 }],
    });
    expect(store.krxCloseFilledAtFor(SAMSUNG, day1)).toBe(t153020);
    expect(store.isKrxCloseFilled(SAMSUNG, day1)).toBe(true);
    expect(listener.mock.calls.length).toBe(callsBeforeFill + 1);

    receive({
      type: "feed_book",
      sub: "s1",
      book: { t: t153025, asks: [], bids: [], totalAskQty: 0, totalBidQty: 0, expected: { price: 71_500, qty: 600 } },
    });
    expect(store.getCallAuction(SAMSUNG, "krx", day1, "closing")).toHaveLength(2);
    expect(store.getCallAuction(SAMSUNG, "nxt", day1, "nxt_after")).toEqual([{ t: t153025, price: 71_500, qty: 600 }]);

    store.clear();
    expect(store.isKrxCloseFilled(SAMSUNG, day1)).toBe(false);

    const hynixFill = kstUnix(DAY1, "15:30:18");
    store.applyDay({
      symbol: HYNIX,
      day: DAY1,
      asOf: t153025,
      sessions: [
        {
          id: `${HYNIX}:krx:${DAY1}:closing`,
          symbol: HYNIX,
          market: "krx",
          kind: "closing",
          vi: null,
          startedAt: kstUnix(DAY1, "15:20:00"),
          endedAt: hynixFill,
          outcome: { t: hynixFill, price: 200_000, qty: 500 },
          points: [{ t: t153010, price: 199_500, qty: 300 }],
        },
      ],
    });
    expect(store.krxCloseFilledAtFor(HYNIX, day1)).toBe(hynixFill);

    store.recordCallAuction(HYNIX, "opening", { price: 201_000, qty: 100 }, kstUnix(DAY2, "08:30:05"));
    expect(store.krxCloseFilledAtFor(HYNIX, day1)).toBeNull();
    expect(store.isKrxCloseFilled(HYNIX, kstDayOf(DAY2_0905))).toBe(false);

    unsubscribe();
    stopBook();
    stopTrades();
  });

  test("hydrate retries after 429 retryAt, stops after 3 consecutive 429s, and aborts on clear", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const limited = () => new ApiRequestError("rate_limited", "한도 초과", { reason: "rate_limited", retryAt: Math.ceil(Date.now() / 1000) + 1 });
    const day: ExpectedHistoryDay = {
      symbol: SAMSUNG,
      day: DAY1,
      asOf: VI_1 + 10,
      sessions: [
        {
          id: `${SAMSUNG}:krx:${DAY1}:vi:${VI_1}`,
          symbol: SAMSUNG,
          market: "krx",
          kind: "vi",
          vi: { direction: "up", staticOrDynamic: "static", triggerPrice: 77_000, base: 70_000 },
          startedAt: VI_1,
          endedAt: null,
          outcome: null,
          points: [{ t: VI_1 + 5, price: 77_100, qty: 100 }],
        },
      ],
    };
    try {
      let calls = 0;
      const store = new ExpectedHistoryStore(undefined, undefined, async () => {
        calls += 1;
        if (calls === 1) throw limited();
        return day;
      });
      const done = store.hydrate(SAMSUNG, "krx");
      await vi.advanceTimersByTimeAsync(3_500);
      await done;
      expect(calls).toBe(2);
      expect(store.get(SAMSUNG, "krx", VI_1)).toEqual([{ t: VI_1 + 5, price: 77_100, qty: 100 }]);

      let failCalls = 0;
      const failStore = new ExpectedHistoryStore(undefined, undefined, async () => {
        failCalls += 1;
        throw limited();
      });
      const failed = failStore.hydrate(SAMSUNG, "krx");
      for (let i = 0; i < 3; i += 1) await vi.advanceTimersByTimeAsync(3_500);
      await failed;
      expect(failCalls).toBe(3);
      expect(failStore.get(SAMSUNG, "krx", VI_1)).toEqual([]);

      let abortCalls = 0;
      const abortStore = new ExpectedHistoryStore(undefined, undefined, async () => {
        abortCalls += 1;
        throw limited();
      });
      const pending = abortStore.hydrate(SAMSUNG, "krx");
      await Promise.resolve();
      abortStore.clear();
      await pending;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(abortCalls).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  test("uses delayed-open tradingHours for recordCallAuction, onFeedTap, and mergeSession on CSAT day (10:00~16:30)", () => {
    const links: TransportEvents[] = [];
    const socket = new MarketSocket({
      url: () => "ws://test/api/ws",
      connect: (_url, on) => {
        links.push(on);
        return { send: () => undefined, close: () => undefined };
      },
    });
    const book = new ViBook(socket);
    const csatByDate = { "20261124": { openMinute: 600, closeMinute: 990 } };
    const store = new ExpectedHistoryStore(socket, book, undefined, () => ({ ...WEEKDAY_CALENDAR, tradingHours: csatByDate }));
    socket.start();
    const receive = (...messages: ServerMessage[]) => {
      for (const message of messages) links.at(-1)!.message(JSON.stringify(message));
    };
    const stopBook = socket.subscribeFeed({ symbol: SAMSUNG, kind: "book", venue: "combined" }, () => undefined);
    const stopTrades = socket.subscribeFeed({ symbol: SAMSUNG, kind: "trades", venue: "combined" }, () => undefined);
    store.setNxtEnabled(SAMSUNG, true);
    receive(HELLO);

    const day1 = kstDayOf(kstUnix(DAY1, "10:00:00"));
    store.recordCallAuction(SAMSUNG, "opening", { price: 70_000, qty: 100 }, kstUnix(DAY1, "08:55:00"));
    expect(store.getCallAuction(SAMSUNG, "krx", day1, "opening")).toEqual([]);
    const t0950 = kstUnix(DAY1, "09:50:00");
    store.recordCallAuction(SAMSUNG, "opening", { price: 70_100, qty: 120 }, t0950);
    expect(store.getCallAuction(SAMSUNG, "krx", day1, "opening")).toEqual([{ t: t0950, price: 70_100, qty: 120 }]);

    receive({
      type: "feed_trades",
      sub: "s2",
      seq: 1,
      trades: [{ t: kstUnix(DAY1, "15:30:10"), price: 71_000, qty: 50, venue: "krx", strength: 100 }],
    });
    expect(store.isKrxCloseFilled(SAMSUNG, day1)).toBe(false);

    const t163010 = kstUnix(DAY1, "16:30:10");
    const t163020 = kstUnix(DAY1, "16:30:20");
    const t163025 = kstUnix(DAY1, "16:30:25");
    receive({
      type: "feed_book",
      sub: "s1",
      book: { t: t163010, asks: [], bids: [], totalAskQty: 0, totalBidQty: 0, expected: { price: 71_300, qty: 400 } },
    });
    expect(store.getCallAuction(SAMSUNG, "krx", day1, "closing")).toEqual([{ t: t163010, price: 71_300, qty: 400 }]);

    receive({
      type: "feed_trades",
      sub: "s2",
      seq: 2,
      trades: [{ t: t163020, price: 71_400, qty: 500, venue: "krx", strength: 101 }],
    });
    expect(store.krxCloseFilledAtFor(SAMSUNG, day1)).toBe(t163020);

    receive({
      type: "feed_book",
      sub: "s1",
      book: { t: t163025, asks: [], bids: [], totalAskQty: 0, totalBidQty: 0, expected: { price: 71_500, qty: 600 } },
    });
    expect(store.getCallAuction(SAMSUNG, "nxt", day1, "nxt_after")).toEqual([{ t: t163025, price: 71_500, qty: 600 }]);

    const hynixFill = kstUnix(DAY1, "16:30:15");
    store.applyDay({
      symbol: HYNIX,
      day: DAY1,
      asOf: t163025,
      sessions: [
        {
          id: `${HYNIX}:krx:${DAY1}:closing`,
          symbol: HYNIX,
          market: "krx",
          kind: "closing",
          vi: null,
          startedAt: kstUnix(DAY1, "16:20:00"),
          endedAt: hynixFill,
          outcome: { t: hynixFill, price: 200_000, qty: 500 },
          points: [
            { t: t163010, price: 199_500, qty: 300 },
            { t: hynixFill, price: 200_000, qty: 500 },
          ],
        },
      ],
    });
    expect(store.krxCloseFilledAtFor(HYNIX, day1)).toBe(hynixFill);
    expect(store.getCallAuction(HYNIX, "krx", day1, "closing")).toEqual([{ t: t163010, price: 199_500, qty: 300 }]);

    stopBook();
    stopTrades();
  });
});

test.each([["charts", 0], ["realtime", 1]] as const)("%s 등급 방문자는 예상 체결 기록을 %i번 조회한다", async (visitorAccess, reads) => {
  usePersistStore.getState().setPhase({ kind: "visitor" });
  useServerModeStore.setState({ visitorAccess });
  const { store, fetcher } = setup();

  await store.hydrate(SAMSUNG, "krx");

  expect(fetcher).toHaveBeenCalledTimes(reads);
  usePersistStore.getState().setPhase({ kind: "ready" });
  useServerModeStore.setState({ visitorAccess: "closed" });
});
