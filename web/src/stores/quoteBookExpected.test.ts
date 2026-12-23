import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { FeedBody } from "../api/generated/contract/FeedBody";
import type { Quote } from "../api/generated/Quote";
import { useServerClock } from "../api/serverClock";
import { useServerCalendarStore } from "../api/serverMode";
import { EngineFeed } from "../feed/direct/engineFeed";
import type { QuoteEvent } from "../feed/marketSocket";
import type { HubEvent, QuoteTier, StreamRef } from "../feed/protocol";
import { publicWatchRoute } from "../feed/quotes";
import type { DirectEngine } from "../feed/router";
import { SeatWants } from "../feed/seats";
import type { TradingHoursByDate } from "../lib/marketSession";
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
const openedBooks: QuoteBook[] = [];

afterEach(() => {
  for (const book of openedBooks.splice(0)) book.clear();
  useServerClock.setState({ serverTimeOrigin: null });
  useServerCalendarStore.setState({ tradingHours: {} });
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
    vi.setSystemTime(at("08:50:00") * 1000);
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
    openedBooks.push(book);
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
      expected: (clock: string, price: number, venue: "combined" | "krx" = "combined", previousClose = 0, date?: string) => emit({ type: "expected_price", venue, symbol: CODE, price, previousClose, t: at(clock, date) }),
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
    const { book, heard, expected, trade } = await openBook();
    vi.setSystemTime(at("08:55:00") * 1000);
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

  test("시세에 전일 종가가 없어도 예상체결가가 전일 종가를 주면 보인다", async () => {
    const { book, expected, trade } = await openBook();
    trade(traded("08:49:59", 35_000), true);
    expected("08:55:01", 35_700, "combined", 34_000);
    expect(book.get(CODE).quote).toMatchObject({ price: 35_700, change: 1_700, changeRate: 5, source: "expected" });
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

  test.each(["목록에서 빠지면", "시세 흐름이 다시 시작되면", "자리가 제한되면"] as const)("%s 마지막 체결은 살아 있는 값으로 주지 않지만 따로 물으면 준다", async (cause) => {
    const { book, release, resync, limit, expected, trade } = await openBook();
    const last = traded("08:49:59", 35_400);
    trade(last);
    expected("08:55:01", 35_700);
    if (cause === "목록에서 빠지면") release();
    else if (cause === "시세 흐름이 다시 시작되면") resync();
    else limit([CODE]);
    await vi.advanceTimersByTimeAsync(0);
    expect(book.get(CODE)).toMatchObject({ quote: { source: "expected" }, stale: true });
    expect(book.get(CODE).lastTrade).toBeUndefined();
    expect(book.lastRatedTrade(CODE)).toBe(last);
  });

  test("서버가 예상체결가를 시세로 보내는 로컬 모드에서 흐름이 다시 시작된 뒤 온 예상체결가는 옛 체결을 살리지 않는다", async () => {
    const { book, resync, trade } = await openBook();
    const last = traded("08:49:59", 35_400);
    trade(last);
    resync();
    trade(traded("08:55:01", 35_700, { source: "expected", volume: 0 }));
    expect(book.get(CODE)).toMatchObject({ quote: { price: 35_700, source: "expected" }, stale: false });
    expect(book.get(CODE).lastTrade).toBeUndefined();
    expect(book.lastRatedTrade(CODE)).toBe(last);
  });

  test.each(["목록에서 빠졌다 돌아온", "시세 흐름이 다시 시작된", "자리가 제한됐다 풀린"] as const)("로컬 모드에서 예상체결가를 보이다 %s 줄은 새 예상체결가가 와도 옛 체결을 살리지 않는다", async (cause) => {
    const { book, release, resync, limit, trade } = await openBook();
    const last = traded("08:49:59", 35_400);
    trade(last);
    trade(traded("08:55:01", 35_700, { source: "expected", volume: 0 }));
    expect(book.get(CODE).lastTrade).toBe(last);
    if (cause === "목록에서 빠졌다 돌아온") {
      release();
      await vi.advanceTimersByTimeAsync(0);
      book.lease([CODE]);
      await vi.advanceTimersByTimeAsync(0);
    } else if (cause === "시세 흐름이 다시 시작된") resync();
    else {
      limit([CODE]);
      limit([]);
    }
    trade(traded("08:55:02", 35_800, { source: "expected", volume: 0 }));
    expect(book.get(CODE)).toMatchObject({ quote: { price: 35_800, source: "expected" }, stale: false });
    expect(book.get(CODE).lastTrade).toBeUndefined();
    expect(book.lastRatedTrade(CODE)).toBe(last);
  });

  test("거래소를 바꾸면 마지막 체결을 잊는다", async () => {
    const { book, trade } = await openBook();
    trade(traded("08:49:59", 35_400));
    book.setVenue("krx");
    expect(book.lastRatedTrade(CODE)).toBeUndefined();
  });
});

const atMs = (clock: string, date = "2026-11-10"): number => Date.parse(`${date}T${clock}+09:00`);

const stockState = (clock: string, price: number, date?: string) => ({ atMs: atMs(clock, date), price, previousClose: 35_000, open: 35_000, high: price, low: 35_000, volume: 10, tradedWon: 1_000_000_000 });

function fakeHub() {
  const subs = new Map<(event: HubEvent) => void, StreamRef>();
  const snapshots = new Map<string, FeedBody>();
  const rejected = new Set<StreamRef["channel"]>();
  const keyOf = ({ channel, symbol }: StreamRef) => `${channel}|${symbol}`;
  const frame = (handler: (event: HubEvent) => void, stream: StreamRef, kind: "snapshot" | "delta", body: FeedBody) =>
    handler({ type: "frame", stream, frame: { kind, venue: stream.venue, symbol: 0, sequence: 1, body } });
  return {
    subscribe: (stream: StreamRef, handler: (event: HubEvent) => void) => {
      subs.set(handler, stream);
      queueMicrotask(() => {
        if (!subs.has(handler)) return;
        if (rejected.has(stream.channel)) return handler({ type: "rejected", stream, reason: "subscription_limit" });
        handler({ type: "subscribed", stream });
        const snapshot = snapshots.get(keyOf(stream));
        if (snapshot !== undefined) frame(handler, stream, "snapshot", snapshot);
      });
      return () => {
        subs.delete(handler);
      };
    },
    reject: (channel: StreamRef["channel"]) => rejected.add(channel),
    push: (symbol: string, body: FeedBody) => {
      snapshots.set(keyOf({ channel: body.channel, venue: "combined", symbol }), body);
      if (rejected.has(body.channel)) return;
      for (const [handler, stream] of [...subs]) if (stream.channel === body.channel && stream.symbol === symbol) frame(handler, stream, "delta", body);
    },
    link: (channel: StreamRef["channel"], live: boolean) => {
      for (const [handler, stream] of [...subs]) if (stream.channel === channel) handler({ type: "link", stream, live, atMs: Date.now() });
    },
  };
}

interface RouteBookOptions {
  readonly direct?: DirectEngine | null;
  readonly nxtEnabled?: boolean | undefined;
  readonly tier?: QuoteTier;
  readonly tradingHours?: TradingHoursByDate;
}

const timers = { setTimer: (run: () => void, ms: number) => setTimeout(run, ms), clearTimer: (handle: unknown) => clearTimeout(handle as number) };

async function openRouteBook(hub: ReturnType<typeof fakeHub>, options: RouteBookOptions = {}) {
  const { direct = null, tier = "watch", tradingHours } = options;
  const nxtEnabled = "nxtEnabled" in options ? options.nxtEnabled : true;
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
    nxtEnabled: () => nxtEnabled,
    tradingHours: () => tradingHours ?? useServerCalendarStore.getState().tradingHours,
  });
  openedBooks.push(book);
  const release = book.lease([CODE], { tier });
  await vi.advanceTimersByTimeAsync(100);
  return {
    book,
    release,
    trade: (clock: string, price: number, date?: string) => hub.push(CODE, { channel: "quote", data: stockState(clock, price, date) }),
    expected: (clock: string, price: number, previousClose = 35_000, date?: string) => hub.push(CODE, { channel: "expected", data: { atMs: atMs(clock, date), price, previousClose } }),
  };
}

const shownAt = (book: QuoteBook) => {
  const { quote, limited, stale } = book.get(CODE);
  return { price: quote?.price, change: quote?.change, source: quote?.source, limited, stale };
};
const expectedShown = (price: number, change: number) => ({ price, change, source: "expected", limited: false, stale: false });
const tradeShown = (price: number, change: number) => ({ price, change, source: "realtime", limited: false, stale: false });
const advanceTo = (clock: string, date?: string) => vi.advanceTimersByTimeAsync(atMs(clock, date) - Date.now());

describe("허브가 주는 예상체결가", () => {
  beforeEach(() => {
    vi.setSystemTime(atMs("08:55:00"));
  });

  test("키 없는 사용자의 줄이 예상체결가로 바뀌고 09:00:20 첫 체결에 체결가로 돌아간다", async () => {
    const hub = fakeHub();
    const { book, trade, expected } = await openRouteBook(hub);
    trade("08:49:59", 35_400);
    expected("08:55:01", 35_700);
    expect(shownAt(book)).toEqual(expectedShown(35_700, 700));
    expect(book.get(CODE).quote?.changeRate).toBeCloseTo(2, 9);
    vi.setSystemTime(atMs("09:00:10"));
    expect(shownAt(book)).toEqual(expectedShown(35_700, 700));
    trade("09:00:20", 35_650);
    expect(shownAt(book)).toEqual(tradeShown(35_650, 650));
  });

  test("15:25 종가 동시호가의 값은 15:30:12 종가 체결에 끝난다", async () => {
    vi.setSystemTime(atMs("15:25:00"));
    const hub = fakeHub();
    const { book, trade, expected } = await openRouteBook(hub);
    trade("15:19:59", 35_400);
    expected("15:25:01", 35_700);
    expect(shownAt(book)).toEqual(expectedShown(35_700, 700));
    trade("15:30:12", 35_650);
    expect(shownAt(book)).toEqual(tradeShown(35_650, 650));
  });

  test("장 시작 동시호가 값은 09:00이 지나도 첫 체결 전이면 유지하고, 장 마감 동시호가가 시작되면 새 시세가 없어도 마지막 체결로 돌아간다", async () => {
    const hub = fakeHub();
    const { book, trade, expected } = await openRouteBook(hub);
    trade("08:49:59", 35_400);
    expected("08:59:58", 35_700);
    await advanceTo("09:00:30");
    expect(shownAt(book)).toEqual(expectedShown(35_700, 700));
    await advanceTo("15:19:59");
    expect(shownAt(book)).toEqual(expectedShown(35_700, 700));
    const heard = vi.fn();
    book.subscribe(CODE, heard);
    await advanceTo("15:20:01");
    expect(shownAt(book)).toEqual(tradeShown(35_400, 400));
    expect(heard).toHaveBeenCalledTimes(1);
  });

  test("서버 시각을 맞춘 같은 초에 늦은 폐장 시간이 도착해도 정규장 중 VI 값을 바로 지운다", async () => {
    vi.setSystemTime(atMs("15:25:00"));
    const hub = fakeHub();
    const { book, trade, expected } = await openRouteBook(hub);
    trade("15:24:58", 35_400);
    expected("15:24:59", 35_700);
    expect(shownAt(book)).toEqual(expectedShown(35_700, 700));
    useServerClock.setState({ serverTimeOrigin: Date.now() + 4_000 - performance.now() });
    useServerCalendarStore.setState({ tradingHours: { "20261110": { openMinute: 600, closeMinute: 990 } } });
    expect(shownAt(book)).toEqual(tradeShown(35_400, 400));
  });

  test("장 마감 동시호가 값은 날짜가 바뀌면 새 시세가 없어도 마지막 체결로 돌아간다", async () => {
    vi.setSystemTime(atMs("15:25:00"));
    const hub = fakeHub();
    const { book, trade, expected } = await openRouteBook(hub);
    trade("15:19:59", 35_400);
    expected("15:29:58", 35_700);
    await advanceTo("23:59:59");
    expect(shownAt(book)).toEqual(expectedShown(35_700, 700));
    await advanceTo("00:00:01", "2026-11-11");
    expect(shownAt(book)).toEqual(tradeShown(35_400, 400));
  });

  test("앱 거래소가 NXT이면 쓰지 않는다", async () => {
    const hub = fakeHub();
    const { book, expected } = await openRouteBook(hub);
    book.setVenue("nxt");
    await vi.advanceTimersByTimeAsync(100);
    hub.push(CODE, { channel: "quote", data: stockState("08:49:59", 35_400) });
    expected("08:55:01", 35_700);
    expect(book.get(CODE).quote?.source).not.toBe("expected");
  });

  test.each([
    ["정규장 중 VI의 예상체결가", "10:00:01", "09:59:59", undefined],
    ["KRX 종가 체결 뒤 15:31의 NXT 단일가", "15:31:00", "15:30:12", undefined],
    ["15:35의 NXT 단일가", "15:35:00", "15:19:59", undefined],
    ["08:10 NXT 프리마켓의 예상체결가", "08:10:00", "15:30:00", "2026-11-09"],
  ] as const)("%s는 체결가를 바꾸지 않는다", async (_name, clock, lastTrade, lastTradeDate) => {
    vi.setSystemTime(atMs(clock));
    const hub = fakeHub();
    const { book, trade, expected } = await openRouteBook(hub);
    trade(lastTrade, 35_400, lastTradeDate);
    expected(clock, 35_700);
    expect(shownAt(book)).toEqual(tradeShown(35_400, 400));
  });

  test.each([
    ["장 시작", "09:55:00", "09:49:59", "10:00:20"],
    ["장 마감", "16:25:00", "16:19:59", "16:30:12"],
  ] as const)("10:00에 열고 16:30에 닫는 날의 %s 동시호가 값은 보이고 첫 체결에 끝난다", async (_name, clock, lastTrade, firstTrade) => {
    vi.setSystemTime(atMs(clock));
    const hub = fakeHub();
    const { book, trade, expected } = await openRouteBook(hub, { tradingHours: { "20261110": { openMinute: 600, closeMinute: 990 } } });
    trade(lastTrade, 35_400);
    expected(clock, 35_700);
    expect(shownAt(book)).toEqual(expectedShown(35_700, 700));
    trade(firstTrade, 35_650);
    expect(shownAt(book)).toEqual(tradeShown(35_650, 650));
  });

  test.each([
    ["어제", "08:55:00", "15:29:58", "2026-11-09"],
    ["오늘 장 시작 동시호가", "10:00:00", "08:59:58", undefined],
  ] as const)("뒤늦게 구독해 받은 %s의 값은 보이지 않는다", async (_name, now, clock, date) => {
    const hub = fakeHub();
    hub.push(CODE, { channel: "expected", data: { atMs: atMs(clock, date), price: 35_700, previousClose: 35_000 } });
    hub.push(CODE, { channel: "quote", data: stockState("09:30:00", 35_400, date ?? "2026-11-10") });
    vi.setSystemTime(atMs(now));
    const { book } = await openRouteBook(hub);
    expect(book.get(CODE).quote).toMatchObject({ price: 35_400, source: "realtime" });
  });

  test("끊기면 마지막 체결로 돌아가고 다시 받으면 보인다", async () => {
    const hub = fakeHub();
    const { book, trade, expected } = await openRouteBook(hub);
    trade("08:49:59", 35_400);
    expected("08:55:01", 35_700);
    hub.link("expected", false);
    expect(shownAt(book)).toEqual(tradeShown(35_400, 400));
    expected("08:55:02", 35_800);
    expect(shownAt(book)).toEqual(expectedShown(35_800, 800));
  });

  test("예상체결가만 거절되면 줄은 제한이 아니고 체결가를 보인다", async () => {
    const hub = fakeHub();
    hub.reject("expected");
    const { book, trade, expected } = await openRouteBook(hub);
    trade("08:49:59", 35_400);
    expected("08:55:01", 35_700);
    expect(shownAt(book)).toEqual(tradeShown(35_400, 400));
  });

  test.each([
    ["KRX 전용", "15:30:00"],
    ["NXT 거래", "19:50:00"],
  ])("히트맵 단계에서 NXT 거래 여부를 모르는 %s 종목은 오늘 체결이 없어도 허브의 전일 종가로 계산한다", async (_name, lastTrade) => {
    const hub = fakeHub();
    const { book, trade, expected } = await openRouteBook(hub, { tier: "heatmap", nxtEnabled: undefined });
    trade(lastTrade, 35_400, "2026-11-09");
    expected("08:55:01", 35_700);
    expect(shownAt(book)).toEqual(expectedShown(35_700, 700));
  });
});

describe("직결 자리의 예상체결가", () => {
  const LAST_TRADE = stockState("08:49:59", 35_400);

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
    const hub = fakeHub();
    hub.push(CODE, { channel: "quote", data: LAST_TRADE });
    const app = await openRouteBook(hub, { direct });
    const engineTrade = (clock: string, price: number) => feed.receiveMarket([{ type: "quote", symbol: CODE, venue: "combined", state: stockState(clock, price) }]);
    engineTrade("08:49:59", 35_400);
    const engineExpected = (clock: string, price: number) =>
      feed.receiveMarket([{ type: "book", symbol: CODE, venue: "combined", state: { atMs: atMs(clock), asks: [], bids: [], totalAskQuantity: 0, totalBidQuantity: 0, expected: { price, quantity: 10 } } }]);
    engineExpected("08:51:00", 35_700);
    expect(shownAt(app.book)).toEqual(expectedShown(35_700, 700));
    const seat = async (codes: string[]) => {
      seated = new Set(codes);
      feed.setSeats(seated, true);
      for (const listener of [...seatListeners]) listener();
      await vi.advanceTimersByTimeAsync(10_000);
    };
    return { ...app, hub, engineExpected, engineTrade, seat };
  }

  test("자리를 잃으면 허브의 값을 잇고 되찾으면 직결의 값을 잇는다", async () => {
    const { book, hub, engineExpected, expected, seat } = await openSeatedBook();
    await seat([]);
    expected("08:58:00", 36_100);
    expect(shownAt(book)).toEqual(expectedShown(36_100, 1_100));
    await seat([CODE]);
    hub.push(CODE, { channel: "quote", data: LAST_TRADE });
    engineExpected("08:59:00", 36_200);
    expect(shownAt(book)).toEqual(expectedShown(36_200, 1_200));
  });

  test("자리를 잃고 허브가 예상체결가를 거절하면 마지막 체결로 돌아간다", async () => {
    const { book, hub, seat } = await openSeatedBook();
    hub.reject("expected");
    await seat([]);
    expect(shownAt(book)).toEqual(tradeShown(35_400, 400));
  });

  test("히트맵 단계로만 남으면 허브의 값을 보인다", async () => {
    const { book, release, expected } = await openSeatedBook();
    book.lease([CODE], { tier: "heatmap" });
    release();
    await vi.advanceTimersByTimeAsync(5_000);
    expected("08:58:00", 36_100);
    expect(shownAt(book)).toEqual(expectedShown(36_100, 1_100));
  });

  test("09:00 뒤 첫 체결 전에 목록에서 빠졌다 돌아와도 예상체결가를 유지한다", async () => {
    const { book, release } = await openSeatedBook();
    release();
    await vi.advanceTimersByTimeAsync(0);
    vi.setSystemTime(atMs("09:00:10"));
    book.lease([CODE]);
    await vi.advanceTimersByTimeAsync(100);
    expect(book.get(CODE).quote).toMatchObject({ price: 35_700, source: "expected" });
  });

  test("장 시작 동시호가 값은 09:00이 지나도 첫 체결 전이면 유지하고, 장 마감 동시호가가 시작되면 새 시세가 없어도 마지막 체결로 돌아간다", async () => {
    const { book, engineExpected } = await openSeatedBook();
    engineExpected("08:59:58", 35_800);
    await advanceTo("09:00:30");
    expect(shownAt(book)).toEqual(expectedShown(35_800, 800));
    await advanceTo("15:19:59");
    expect(shownAt(book)).toEqual(expectedShown(35_800, 800));
    await advanceTo("15:20:01");
    expect(shownAt(book)).toEqual(tradeShown(35_400, 400));
  });

  test("장 마감 동시호가 값은 날짜가 바뀌면 새 시세가 없어도 마지막 체결로 돌아간다", async () => {
    const { book, engineExpected, engineTrade } = await openSeatedBook();
    await advanceTo("15:20:00");
    engineTrade("15:19:59", 35_500);
    engineExpected("15:29:58", 35_800);
    await advanceTo("23:59:59");
    expect(shownAt(book)).toEqual(expectedShown(35_800, 800));
    await advanceTo("00:00:01", "2026-11-11");
    expect(shownAt(book)).toEqual(tradeShown(35_500, 500));
  });
});
