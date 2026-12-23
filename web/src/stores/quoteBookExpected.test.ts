import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Quote } from "../api/generated/Quote";
import { EngineFeed } from "../feed/direct/engineFeed";
import type { QuoteEvent } from "../feed/marketSocket";
import type { HubEvent, StreamRef } from "../feed/protocol";
import { publicWatchRoute } from "../feed/quotes";
import type { DirectEngine } from "../feed/router";
import { SeatWants } from "../feed/seats";
import { QuoteBook } from "./quoteBook";

const CODE = "005930";

const quote = (price: number, change: number, volume: number, source: Quote["source"]): Quote => ({
  symbol: CODE,
  price,
  change,
  changeRate: (change / (price - change)) * 100,
  volume,
  t: 1_000,
  source,
  venue: "combined",
});

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

test("예상 시세는 앞 줄의 거래량을 지운다고 보지 않는다", async () => {
  let emit: (e: QuoteEvent) => void = () => {};
  const book = new QuoteBook({
    socket: {
      setWatch: () => {},
      onQuotes: (handler) => {
        emit = handler;
        return () => {};
      },
    },
    fetchQuotePages: (symbols) => [{ symbols, quotes: new Promise(() => {}) }],
  });
  book.lease([CODE]);
  await vi.advanceTimersByTimeAsync(0);
  emit({ type: "quotes", venue: "combined", quotes: [quote(177_500, 0, 1_000, "realtime")] });
  emit({ type: "quotes", venue: "combined", quotes: [quote(194_900, 17_400, 0, "expected")] });
  const row = book.get(CODE).quote;
  expect(row).toMatchObject({ price: 194_900, change: 17_400, source: "expected", volume: 1_000 });
  expect(row?.changeRate).toBeCloseTo((17_400 / 177_500) * 100, 9);
});

test("거래량·거래대금만 채우는 조회 응답은 가격을 받은 시각을 바꾸지 않는다", async () => {
  vi.setSystemTime(1_000_000);
  let emit: (e: QuoteEvent) => void = () => {};
  let answer: (quotes: Quote[]) => void = () => {};
  const book = new QuoteBook({
    socket: {
      setWatch: () => {},
      onQuotes: (handler) => {
        emit = handler;
        return () => {};
      },
    },
    fetchQuotePages: (symbols) => [{ symbols, quotes: new Promise((resolve) => (answer = resolve)) }],
  });
  book.lease([CODE]);
  await vi.advanceTimersByTimeAsync(0);
  expect(book.priceReceivedAt(CODE)).toBeNull();
  emit({ type: "quotes", venue: "combined", quotes: [quote(177_500, 0, 1_000, "realtime")] });
  await vi.advanceTimersByTimeAsync(5_000);
  answer([{ ...quote(177_000, 0, 1_000, "polled"), tradedMillionWon: 177 }]);
  await vi.advanceTimersByTimeAsync(0);
  expect(book.get(CODE).quote).toMatchObject({ price: 177_500, tradedMillionWon: 177 });
  expect(book.priceReceivedAt(CODE)).toBe(1_000);
  emit({ type: "quotes", venue: "combined", quotes: [quote(177_600, 100, 1_100, "realtime")] });
  expect(book.priceReceivedAt(CODE)).toBe(1_005);
});

describe("동시호가 예상체결가", () => {
  const at = (clock: string, date = "2026-11-10"): number => Date.parse(`${date}T${clock}+09:00`) / 1000;
  const traded = (clock: string, price: number, patch: Partial<Quote> = {}): Quote => ({ ...quote(price, price - 35_000, 1_000, "realtime"), t: at(clock), tradedMillionWon: 35, ...patch });

  async function openBook(nxtEnabled: boolean | undefined = true) {
    let emit: (e: QuoteEvent) => void = () => {};
    let answer: (quotes: Quote[]) => void = () => {};
    const book = new QuoteBook({
      socket: {
        setWatch: () => {},
        onQuotes: (handler) => {
          emit = handler;
          return () => {};
        },
      },
      fetchQuotePages: (symbols) => [{ symbols, quotes: new Promise((resolve) => (answer = resolve)) }],
      nxtEnabled: () => nxtEnabled,
      tradingHours: () => ({}),
    });
    const release = book.lease([CODE]);
    await vi.advanceTimersByTimeAsync(0);
    const heard = vi.fn();
    book.subscribe(CODE, heard);
    return {
      book,
      heard,
      release,
      resync: () => emit({ type: "resync" }),
      endExpected: () => emit({ type: "expected_price_ended", symbol: CODE }),
      limit: (symbols: string[]) => emit({ type: "watch_limited", symbols }),
      poll: async (polled: Quote) => {
        answer([polled]);
        await vi.advanceTimersByTimeAsync(0);
      },
      trade: (q: Quote, withoutPreviousClose = false) => emit({ type: "quotes", venue: "combined", quotes: [q], ...(withoutPreviousClose && { withoutPreviousClose: [CODE] }) }),
      expected: (clock: string, price: number, venue: "combined" | "krx" = "combined") => emit({ type: "expected_price", venue, symbol: CODE, price, t: at(clock) }),
    };
  }

  test("첫 조회 응답보다 먼저 온 예상체결가는 응답이 오면 바로 보인다", async () => {
    const { book, expected, poll } = await openBook();
    expected("08:55:01", 35_700);
    expect(book.get(CODE).quote).toBeUndefined();
    const polled = traded("08:49:59", 35_400, { source: "polled" });
    await poll(polled);
    expect(book.get(CODE)).toMatchObject({ quote: { price: 35_700, change: 700, source: "expected", volume: 1_000, tradedMillionWon: 35 }, lastTrade: polled });
  });

  test("같은 상태면 같은 객체를 주고, 가격이 같은 예상체결가는 알리지 않으며, 받은 시각을 바꾸지 않는다", async () => {
    vi.setSystemTime(at("08:55:00") * 1000);
    const { book, heard, expected, trade } = await openBook();
    trade(traded("08:49:59", 35_400));
    vi.setSystemTime(at("08:55:30") * 1000);
    expected("08:55:01", 35_700);
    const shown = book.get(CODE);
    expect(book.get(CODE)).toBe(shown);
    expect(heard).toHaveBeenCalledTimes(2);
    expected("08:55:02", 35_700);
    expect(book.get(CODE)).toBe(shown);
    expect(heard).toHaveBeenCalledTimes(2);
    expected("08:55:03", 35_350);
    expect(book.get(CODE).quote).toMatchObject({ price: 35_350, change: 350 });
    expect(heard).toHaveBeenCalledTimes(3);
    expect(book.priceReceivedAt(CODE)).toBe(at("08:55:00"));
  });

  test("첫 체결이 오면 체결가로 돌아가고 마지막 체결을 따로 두지 않으며, 뒤늦은 예상체결가는 무시한다", async () => {
    const { book, expected, trade } = await openBook();
    trade(traded("08:49:59", 35_400));
    expected("08:59:58", 35_700);
    const first = traded("09:00:20", 35_650);
    trade(first);
    expect(book.get(CODE)).toEqual({ quote: first, limited: false, stale: false });
    expected("09:00:19", 35_800);
    expected("09:02:00", 36_000);
    expect(book.get(CODE).quote).toBe(first);
  });

  test("누적 거래량 없이 온 첫 체결도 예상체결가를 끝낸다", async () => {
    const { book, expected, poll, trade } = await openBook(false);
    await poll(traded("08:54:50", 35_000, { source: "polled", volume: 0, tradedMillionWon: 0 }));
    expected("08:59:58", 35_700);
    expect(book.get(CODE).quote).toMatchObject({ price: 35_700, source: "expected" });
    trade(traded("09:00:20", 35_650, { volume: 0, tradedMillionWon: undefined }));
    expect(book.get(CODE).quote).toMatchObject({ price: 35_650, change: 650, source: "realtime" });
  });

  test("전일 종가를 모르는 동안은 예상체결가를 보이지 않고, 조회 응답으로 알게 되면 보인다", async () => {
    const { book, expected, trade, poll } = await openBook();
    trade(traded("08:49:59", 35_000), true);
    expected("08:55:01", 35_700);
    expect(book.get(CODE).quote).toMatchObject({ price: 35_000, source: "realtime" });
    await poll(traded("08:49:58", 35_000, { source: "polled" }));
    expect(book.get(CODE).quote).toMatchObject({ price: 35_700, change: 700, source: "expected" });
  });

  test("자리를 받기 전에 조회한 옛 시세 위에도 예상체결가는 살아 있는 값으로 보이고, 옛 시세를 마지막 체결로 주지 않는다", async () => {
    const { book, limit, expected, poll } = await openBook();
    limit([CODE]);
    await poll(traded("08:49:59", 35_400, { source: "polled" }));
    limit([]);
    expect(book.get(CODE)).toMatchObject({ quote: { price: 35_400 }, stale: true });
    expected("08:55:01", 35_700);
    expect(book.get(CODE)).toMatchObject({ quote: { price: 35_700, source: "expected" }, limited: false, stale: false });
    expect(book.get(CODE).lastTrade).toBeUndefined();
    limit([CODE]);
    expect(book.get(CODE)).toMatchObject({ limited: true, stale: true });
  });

  test("시세 흐름이 다시 시작되면 먼저 받은 예상체결가는 옛 값이 되고 새 예상체결가가 오면 살아난다", async () => {
    const { book, resync, expected, trade } = await openBook();
    trade(traded("08:49:59", 35_400));
    expected("08:55:01", 35_700);
    resync();
    expect(book.get(CODE)).toMatchObject({ quote: { price: 35_700, source: "expected" }, stale: true });
    expect(book.get(CODE).lastTrade).toBeUndefined();
    expected("08:55:02", 35_700);
    expect(book.get(CODE)).toMatchObject({ quote: { price: 35_700, source: "expected" }, stale: false });
  });

  test("목록에서 빠진 종목의 예상체결가는 옛 값으로 남는다", async () => {
    const { book, release, expected, trade } = await openBook();
    trade(traded("08:49:59", 35_400));
    expected("08:55:01", 35_700);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(book.get(CODE)).toMatchObject({ quote: { price: 35_700, source: "expected" }, stale: true });
    expected("08:55:02", 35_800);
    expect(book.get(CODE).quote?.price).toBe(35_700);
  });

  test("예상체결가가 끝났다는 알림이 오면 마지막 체결로 돌아가고, 새 예상체결가가 오면 다시 보인다", async () => {
    const { book, expected, endExpected, trade } = await openBook();
    const last = traded("08:49:59", 35_400);
    trade(last);
    expected("08:55:01", 35_700);
    endExpected();
    expect(book.get(CODE)).toEqual({ quote: last, limited: false, stale: false });
    expected("08:55:02", 35_800);
    expect(book.get(CODE).quote).toMatchObject({ price: 35_800, source: "expected" });
  });

  test("09:00 뒤 첫 체결 전에 목록을 떠났다 돌아와 거래량 0인 시세를 다시 조회해도 예상체결가를 유지하고 첫 체결에 끝난다", async () => {
    const { book, release, expected, endExpected, trade, poll } = await openBook(false);
    const untraded = (clock: string) => traded(clock, 35_400, { change: 0, changeRate: 0, volume: 0, tradedMillionWon: 0, source: "polled" });
    await poll(untraded("08:54:50"));
    expected("08:59:58", 35_700);
    release();
    await vi.advanceTimersByTimeAsync(0);
    endExpected();
    book.lease([CODE]);
    await vi.advanceTimersByTimeAsync(0);
    await poll(untraded("09:00:05"));
    expect(book.get(CODE)).toMatchObject({ quote: { price: 35_700, change: 300, source: "expected" }, stale: false });
    const first = traded("09:00:20", 35_650);
    trade(first);
    expect(book.get(CODE)).toEqual({ quote: first, limited: false, stale: false });
  });

  test("다른 거래소의 예상체결가는 버리고, 거래소를 바꾸면 받은 예상체결가를 지운다", async () => {
    const { book, expected, trade, poll } = await openBook();
    trade(traded("08:49:59", 35_400));
    expected("08:55:01", 35_700, "krx");
    expect(book.get(CODE).quote?.source).toBe("realtime");
    expected("08:55:01", 35_700);
    expect(book.get(CODE).quote?.source).toBe("expected");
    book.setVenue("krx");
    expect(book.get(CODE).quote).toBeUndefined();
    await poll(traded("08:49:59", 35_400, { source: "polled", venue: "krx" }));
    expect(book.get(CODE).quote).toMatchObject({ price: 35_400, source: "polled" });
    expected("08:55:02", 35_800, "krx");
    expect(book.get(CODE).quote).toMatchObject({ price: 35_800, source: "expected" });
  });

  test("서버가 예상체결가를 시세로 보내는 로컬 모드도 마지막 체결을 함께 준다", async () => {
    const { book, trade } = await openBook();
    const last = traded("08:49:59", 35_400);
    trade(last);
    trade(traded("08:55:01", 35_700, { source: "expected", volume: 0 }));
    expect(book.get(CODE)).toMatchObject({ quote: { price: 35_700, change: 700, source: "expected", volume: 1_000 }, lastTrade: last });
  });
});

describe("직결 자리의 예상체결가", () => {
  const atMs = (clock: string): number => Date.parse(`2026-11-10T${clock}+09:00`);
  const LAST_TRADE = { atMs: atMs("08:49:59"), price: 35_400, previousClose: 35_000, open: 35_000, high: 35_400, low: 35_000, volume: 10, tradedWon: 1_000_000_000 };
  const timers = { setTimer: (run: () => void, ms: number) => setTimeout(run, ms), clearTimer: (handle: unknown) => clearTimeout(handle as number) };

  async function openSeatedBook() {
    vi.setSystemTime(atMs("08:50:00"));
    const feed = new EngineFeed({ now: () => Date.now() });
    let seated = new Set([CODE]);
    feed.setSeats(seated, true);
    const seatListeners = new Set<() => void>();
    const direct: DirectEngine = {
      feed,
      presence: {
        direct: (symbol) => seated.has(symbol),
        subscribe: (listener) => {
          seatListeners.add(listener);
          return () => seatListeners.delete(listener);
        },
      },
      wants: new SeatWants(() => {}, timers),
    };
    const hub = {
      subscribe: (stream: StreamRef, handler: (event: HubEvent) => void) => {
        queueMicrotask(() => {
          handler({ type: "subscribed", stream });
          handler({ type: "frame", stream, frame: { kind: "snapshot", venue: stream.venue, symbol: 0, sequence: 1, body: { channel: "quote", data: LAST_TRADE } } });
        });
        return () => {};
      },
    };
    const route = publicWatchRoute({ hub, direct, deps: { now: () => Date.now(), ...timers } });
    let emit: (e: QuoteEvent) => void = () => {};
    const book = new QuoteBook({
      socket: {
        setWatch: (symbols, venue, tiers) => route.watch(symbols, venue, emit, tiers),
        onQuotes: (handler) => {
          emit = handler;
          return () => {};
        },
      },
      fetchQuotePages: (symbols) => [{ symbols, quotes: new Promise(() => {}) }],
      nxtEnabled: () => true,
      tradingHours: () => ({}),
    });
    const release = book.lease([CODE]);
    await vi.advanceTimersByTimeAsync(100);
    feed.receiveMarket([{ type: "quote", symbol: CODE, venue: "combined", state: LAST_TRADE }]);
    const expected = (clock: string, price: number) =>
      feed.receiveMarket([{ type: "book", symbol: CODE, venue: "combined", state: { atMs: atMs(clock), asks: [], bids: [], totalAskQuantity: 0, totalBidQuantity: 0, expected: { price, quantity: 10 } } }]);
    expected("08:51:00", 35_700);
    expect(book.get(CODE)).toMatchObject({ quote: { price: 35_700, source: "expected" }, stale: false });
    return {
      book,
      release,
      expected,
      loseSeat: () => {
        seated = new Set();
        feed.setSeats(seated, true);
        for (const listener of [...seatListeners]) listener();
      },
    };
  }

  test("동시호가 중 자리를 잃으면 마지막 체결로 돌아간다", async () => {
    const { book, expected, loseSeat } = await openSeatedBook();
    loseSeat();
    await vi.advanceTimersByTimeAsync(5_000);
    expected("08:58:00", 36_100);
    expect(book.get(CODE)).toMatchObject({ quote: { price: 35_400, change: 400, source: "realtime" }, stale: false });
  });

  test("히트맵 단계로만 남으면 마지막 체결로 돌아간다", async () => {
    const { book, expected, release } = await openSeatedBook();
    book.lease([CODE], { tier: "heatmap" });
    release();
    await vi.advanceTimersByTimeAsync(5_000);
    expected("08:58:00", 36_100);
    expect(book.get(CODE)).toMatchObject({ quote: { price: 35_400, change: 400, source: "realtime" }, stale: false });
  });

  test("목록에서 빠진 사이 자리를 잃었으면 다시 볼 때 마지막 체결로 돌아간다", async () => {
    const { book, release, loseSeat } = await openSeatedBook();
    release();
    await vi.advanceTimersByTimeAsync(0);
    loseSeat();
    expect(book.get(CODE)).toMatchObject({ quote: { price: 35_700, source: "expected" }, stale: true });
    book.lease([CODE]);
    await vi.advanceTimersByTimeAsync(100);
    expect(book.get(CODE)).toMatchObject({ quote: { price: 35_400, source: "realtime" }, stale: false });
  });
});
