import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Quote } from "../api/generated/Quote";
import type { SymbolCode } from "../api/generated/SymbolCode";
import type { Venue } from "../api/generated/Venue";
import { ApiRequestError } from "../api/http";
import type { Connection } from "../api/connection";
import type { QuoteEvent } from "../feed/marketSocket";
import type { QuoteTier } from "../feed/protocol";
import { liveOrFetchedQuoteOf, liveQuoteOf, QuoteBook } from "./quoteBook";

const quote = (symbol: SymbolCode, price: number, source: Quote["source"] = "realtime"): Quote => ({
  symbol,
  price,
  change: 0,
  changeRate: 0,
  volume: 1,
  t: 1_000,
  source,
  venue: "combined",
});

interface Fetch {
  symbols: SymbolCode[];
  venue: Venue;
  resolve(quotes: Quote[]): void;
  reject(error: unknown): void;
}

function setup() {
  const watches: SymbolCode[][] = [];
  const watchVenues: Venue[] = [];
  const watchTiers: (ReadonlyMap<SymbolCode, QuoteTier> | undefined)[] = [];
  const fetches: Fetch[] = [];
  let emit: (e: QuoteEvent) => void = () => {};
  let notifyConnection: (c: Connection) => void = () => {};
  const book = new QuoteBook({
    socket: {
      setWatch: (symbols, venue, tiers) => {
        watches.push([...symbols]);
        watchVenues.push(venue);
        watchTiers.push(tiers);
      },
      onQuotes: (handler) => {
        emit = handler;
        return () => {};
      },
      watch: (listener) => {
        notifyConnection = listener;
        listener({ socket: "open", status: { realtime: "live", since: 1_000, backfilling: false } });
        return () => {};
      },
    },
    fetchQuotePages: (symbols, venue) => [
      {
        symbols,
        quotes: new Promise((resolve, reject) => {
          fetches.push({ symbols: [...symbols], venue, resolve, reject });
        }),
      },
    ],
  });
  const price = (code: SymbolCode) => book.get(code).quote?.price;
  const realtime = (...quotes: Quote[]) => emit({ type: "quotes", venue: "combined", quotes });
  const realtimeIn = (venue: Venue, ...quotes: Quote[]) => emit({ type: "quotes", venue, quotes });
  return { book, watches, watchVenues, watchTiers, realtimeIn, fetches, price, realtime, emit: (e: QuoteEvent) => emit(e), setConnection: (c: Connection) => notifyConnection(c) };
}

const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("QuoteBook", () => {
  test("목록에 처음 들어온 종목만 묶어 REST를 한 번 부르고, 합친 목록을 서버에 알린다", async () => {
    const { book, watches, fetches, price } = setup();
    const release = book.lease(["005930", "000660"]);
    await settle();
    expect(watches).toEqual([["005930", "000660"]]);
    expect(fetches.map((f) => f.symbols)).toEqual([["005930", "000660"]]);
    fetches[0]!.resolve([quote("005930", 71_000, "polled"), quote("000660", 180_000, "polled")]);
    await settle();
    expect(price("005930")).toBe(71_000);

    release();
    book.lease(["005930", "000660", "IDX:001"]);
    await settle();
    expect(fetches.map((f) => f.symbols)).toEqual([["005930", "000660"], ["IDX:001"]]);
    expect(price("005930")).toBe(71_000);
  });

  test("순서를 바꾸면 서버에 새 순서만 알리고 REST를 다시 부르지 않는다. 값은 그대로다", async () => {
    const { book, watches, fetches, price } = setup();
    const release = book.lease(["005930", "000660"]);
    await settle();
    fetches[0]!.resolve([quote("005930", 71_000, "polled")]);
    await settle();

    release();
    book.lease(["000660", "005930"]);
    await settle();
    expect(watches).toEqual([
      ["005930", "000660"],
      ["000660", "005930"],
    ]);
    expect(fetches).toHaveLength(1);
    expect(price("005930")).toBe(71_000);
  });

  test("watch_limited와 다시 연결은 REST를 부르지 않는다. 다시 연결되면 limited만 지우고 값은 둔다", async () => {
    const { book, fetches, price, realtime, emit } = setup();
    book.lease(["005930", "000660"]);
    await settle();
    realtime(quote("000660", 180_000));
    emit({ type: "watch_limited", symbols: ["000660"] });
    expect(book.get("000660").limited).toBe(true);
    expect(book.get("005930").limited).toBe(false);

    emit({ type: "resync" });
    await settle();
    expect(book.get("000660")).toEqual({ quote: quote("000660", 180_000), limited: false, stale: true });
    expect(price("000660")).toBe(180_000);

    emit({ type: "watch_limited", symbols: ["005930", "000660"] });
    emit({ type: "watch_limited", symbols: [] });
    await settle();
    expect(fetches).toHaveLength(1);
  });

  test("한 종목의 체결 줄이 끊기면 값은 남기고 실시간이 아니라고 알리며, 다시 이어지면 보이는 줄만 1초 뒤 한 번에 묻는다", async () => {
    const { book, fetches, realtime, emit } = setup();
    book.lease(["005930", "000660"], { front: true });
    book.lease(["035420"]);
    await settle();
    realtime(quote("005930", 70_000), quote("000660", 180_000), quote("035420", 200_000));
    for (const symbol of ["005930", "000660", "035420"]) emit({ type: "quote_link", symbol, live: false });
    expect(book.get("005930")).toEqual({ quote: quote("005930", 70_000), limited: false, stale: true });

    const before = fetches.length;
    for (const symbol of ["005930", "000660", "035420"]) emit({ type: "quote_link", symbol, live: true });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetches.slice(before).map((f) => f.symbols)).toEqual([["005930", "000660"]]);
  });

  test("다시 이어진 줄이 1초 안에 체결을 받으면 REST를 부르지 않는다", async () => {
    const { book, fetches, realtime, emit } = setup();
    book.lease(["005930"], { front: true });
    await settle();
    realtime(quote("005930", 70_000));
    emit({ type: "quote_link", symbol: "005930", live: false });
    emit({ type: "quote_link", symbol: "005930", live: true });
    realtime(quote("005930", 70_100));
    const before = fetches.length;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(book.get("005930").stale).toBe(false);
    expect(fetches).toHaveLength(before);
  });

  test("실시간 값이 REST를 이긴다. REST가 늦게 와도 덮지 않는다", async () => {
    const { book, fetches, price, realtime } = setup();
    book.lease(["005930", "000660"]);
    await settle();
    realtime(quote("005930", 71_500));
    fetches[0]!.resolve([quote("005930", 71_000, "polled"), quote("000660", 180_000, "polled")]);
    await settle();
    expect(price("005930")).toBe(71_500);
    expect(price("000660")).toBe(180_000);

    realtime(quote("000660", 181_000));
    expect(price("000660")).toBe(181_000);
  });

  test("목록에서 빠진 종목은 마지막 값을 stale로 유지하고 limited를 지우며, 다시 들어오면 REST로 갱신한다", async () => {
    const { book, fetches, price, realtime, emit } = setup();
    const release = book.lease(["005930", "000660"]);
    await settle();
    realtime(quote("000660", 180_000));
    emit({ type: "watch_limited", symbols: ["000660"] });

    release();
    const again = book.lease(["005930"]);
    await settle();
    expect(book.get("000660")).toEqual({ quote: quote("000660", 180_000), limited: false, stale: true });
    realtime(quote("000660", 182_000));
    fetches[0]!.resolve([quote("000660", 179_000, "polled")]);
    await settle();
    expect(price("000660")).toBe(180_000);

    again();
    book.lease(["005930", "000660"]);
    await settle();
    expect(fetches.map((f) => f.symbols)).toEqual([["005930", "000660"], ["000660"]]);
    expect(price("000660")).toBe(180_000);
    fetches[1]!.resolve([quote("000660", 183_000, "polled")]);
    await settle();
    expect(price("000660")).toBe(183_000);
  });

  test("빠졌다가 서버가 새로 알리기 전에 다시 들어온 종목은 마지막 watch_limited대로 실시간 아님이다", async () => {
    const { book, emit } = setup();
    const release = book.lease(["005930", "000660"]);
    await settle();
    emit({ type: "watch_limited", symbols: ["000660"] });

    release();
    await settle();
    expect(book.get("000660").limited).toBe(false);
    book.lease(["005930", "000660"]);
    await settle();
    expect(book.get("000660").limited).toBe(true);
    expect(book.get("005930").limited).toBe(false);

    emit({ type: "watch_limited", symbols: [] });
    expect(book.get("000660").limited).toBe(false);
  });

  test("두 목록이 빌리면 순서대로 합치고 겹친 종목은 처음 자리만 남긴다. 마지막 lease가 풀리면 빈 목록을 알린다", async () => {
    const { book, watches, fetches } = setup();
    const desktop = book.lease(["005930", "000660"]);
    await settle();
    const phone = book.lease(["000660", "IDX:001"]);
    await settle();
    expect(watches).toEqual([
      ["005930", "000660"],
      ["005930", "000660", "IDX:001"],
    ]);
    expect(fetches.map((f) => f.symbols)).toEqual([["005930", "000660"], ["IDX:001"]]);
    const subset = book.lease(["IDX:001"]);
    await settle();
    subset();
    await settle();
    expect(watches).toHaveLength(2);

    desktop();
    await settle();
    expect(watches[watches.length - 1]).toEqual(["000660", "IDX:001"]);
    phone();
    await settle();
    expect(watches[watches.length - 1]).toEqual([]);
    expect(fetches).toHaveLength(2);
  });

  test("같은 틱에 lease를 풀고 다시 잡으면(StrictMode) 서버에도 REST에도 한 번만 간다", async () => {
    const { book, watches, fetches } = setup();
    book.lease(["005930"])();
    book.lease(["005930"]);
    await settle();
    expect(watches).toEqual([["005930"]]);
    expect(fetches).toHaveLength(1);
  });

  test("줄마다 자기 종목이 바뀔 때만 알리고, 같은 상태면 같은 객체를 돌려준다", async () => {
    const { book, realtime, emit } = setup();
    book.lease(["005930", "000660"]);
    await settle();
    const calls: SymbolCode[] = [];
    book.subscribe("005930", () => calls.push("005930"));
    const off = book.subscribe("000660", () => calls.push("000660"));
    const before = book.get("005930");
    expect(book.get("005930")).toBe(before);

    realtime(quote("000660", 180_000));
    emit({ type: "watch_limited", symbols: [] });
    expect(book.get("005930")).toBe(before);
    expect(calls).toEqual(["000660"]);

    off();
    realtime(quote("000660", 181_000), quote("005930", 71_000));
    expect(calls).toEqual(["000660", "005930"]);
  });

  test("서버에 닿지 못한 REST는 retry 규칙대로 두 번 다시 부른 뒤에도 보이는 빈 줄이면 60초 안에 다시 묻고 원인이 풀리면 채운다", async () => {
    const { book, fetches, price } = setup();
    book.lease(["005930", "000660"]);
    await settle();
    const network = new ApiRequestError("network", "서버에 연결하지 못했습니다");
    fetches[0]!.reject(network);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetches.map((f) => f.symbols)).toEqual([
      ["005930", "000660"],
      ["005930", "000660"],
    ]);
    fetches[1]!.reject(network);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(fetches).toHaveLength(3);
    fetches[2]!.reject(network);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetches).toHaveLength(4);
    expect(fetches[3]!.symbols).toEqual(["005930", "000660"]);

    fetches[3]!.resolve([quote("005930", 71_000, "polled"), quote("000660", 180_000, "polled")]);
    await settle();
    expect(price("005930")).toBe(71_000);
    expect(price("000660")).toBe(180_000);

    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(fetches).toHaveLength(4);
  });

  test("다시 부를 때는 아직 목록에 있고 값이 없는 종목만 묻는다", async () => {
    const { book, fetches, realtime } = setup();
    const release = book.lease(["005930", "000660", "IDX:001"]);
    await settle();
    fetches[0]!.reject(new ApiRequestError("network", "서버에 연결하지 못했습니다"));
    await settle();
    realtime({ ...quote("005930", 71_000), tradedMillionWon: 500 });
    release();
    book.lease(["005930", "000660"]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetches.map((f) => f.symbols)).toEqual([["005930", "000660", "IDX:001"], ["000660"]]);
  });

  test("닫았다 다시 연 목록은 닫기 전 REST가 늦게 와도 새로 부른 값을 쓴다", async () => {
    const { book, fetches, emit } = setup();
    const close = book.lease(["005930"]);
    await settle();
    emit({ type: "watch_limited", symbols: ["005930"] });
    close();
    await settle();
    book.lease(["005930"]);
    await settle();

    fetches[0]!.resolve([quote("005930", 50_000, "polled")]);
    await settle();
    fetches[1]!.resolve([quote("005930", 51_500, "polled")]);
    await settle();
    expect(book.get("005930")).toEqual({ quote: quote("005930", 51_500, "polled"), limited: true, stale: true });
  });

  test("함께 부른 종목 중 빠졌다 돌아온 종목만 옛 응답을 버린다", async () => {
    const { book, fetches, price } = setup();
    const both = book.lease(["005930", "000660"]);
    await settle();
    both();
    const one = book.lease(["005930"]);
    await settle();
    one();
    book.lease(["005930", "000660"]);
    await settle();
    expect(fetches.map((f) => f.symbols)).toEqual([["005930", "000660"], ["000660"]]);

    fetches[0]!.resolve([quote("005930", 71_000, "polled"), quote("000660", 179_000, "polled")]);
    await settle();
    expect(price("005930")).toBe(71_000);
    expect(price("000660")).toBeUndefined();
    fetches[1]!.resolve([quote("000660", 180_000, "polled")]);
    await settle();
    expect(price("000660")).toBe(180_000);
  });

  test("닫힌 목록의 재시도는 다시 연 목록에서 REST를 더 부르지 않고, 새 진입의 재시도는 그대로 간다", async () => {
    const { book, fetches } = setup();
    const network = new ApiRequestError("network", "서버에 연결하지 못했습니다");
    const close = book.lease(["005930"]);
    await settle();
    fetches[0]!.reject(network);
    await settle();
    close();
    await settle();
    book.lease(["005930"]);
    await settle();

    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetches).toHaveLength(2);
    fetches[1]!.reject(network);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetches.map((f) => f.symbols)).toEqual([["005930"], ["005930"], ["005930"]]);
  });

  test("사람이 고쳐야 하는 실패는 다시 부르지 않는다", async () => {
    const { book, fetches } = setup();
    book.lease(["005930"]);
    await settle();
    fetches[0]!.reject(new ApiRequestError("kiwoom_unavailable", "m", { reason: "unknown_failure", retryAt: null, manualActionRequired: true }));
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(fetches).toHaveLength(1);
  });

  describe("보이는 빈 줄 복구", () => {
    test("200 응답에서 일부 종목이 빠지면 보이는 줄 가운데 빠진 종목만 30초 안에 다시 묻고 채운다", async () => {
      const { book, fetches, price } = setup();
      book.prime(["005930", "000660", "035420", "005380", "051910"]);
      book.lease(["005930", "000660", "035420", "005380"]);
      await settle();
      expect(fetches.map((f) => f.symbols)).toEqual([
        ["005930", "000660", "035420", "005380"],
        ["051910"],
      ]);

      fetches[0]!.resolve([quote("005930", 71_000, "polled"), quote("005380", 240_000, "polled")]);
      fetches[1]!.resolve([]);
      await settle();
      expect([price("005930"), price("000660"), price("035420"), price("005380")]).toEqual([71_000, undefined, undefined, 240_000]);

      await vi.advanceTimersByTimeAsync(30_000);
      expect(fetches).toHaveLength(3);
      expect(fetches[2]!.symbols).toEqual(["000660", "035420"]);

      fetches[2]!.resolve([quote("000660", 180_000, "polled"), quote("035420", 200_000, "polled")]);
      await settle();
      expect([price("005930"), price("000660"), price("035420"), price("005380")]).toEqual([71_000, 180_000, 200_000, 240_000]);

      await vi.advanceTimersByTimeAsync(60_000);
      expect(fetches).toHaveLength(3);
    });

    test("retryAt이 없는 일시 실패 뒤에도 원인이 풀리면 보이는 빈 줄이 60초 안에 채워진다", async () => {
      const { book, fetches, price } = setup();
      const first = book.lease(["005930", "005380"]);
      await settle();
      fetches[0]!.resolve([quote("005930", 71_000, "polled"), quote("005380", 240_000, "polled")]);
      await settle();

      first();
      book.lease(["005930", "000660", "035420", "005380"]);
      await settle();
      expect(fetches[1]!.symbols).toEqual(["000660", "035420"]);

      fetches[1]!.reject(new ApiRequestError("internal", "일시 오류"));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(fetches).toHaveLength(3);
      expect(fetches[2]!.symbols).toEqual(["000660", "035420"]);

      fetches[2]!.resolve([quote("000660", 180_000, "polled"), quote("035420", 200_000, "polled")]);
      await settle();
      expect([price("005930"), price("000660"), price("035420"), price("005380")]).toEqual([71_000, 180_000, 200_000, 240_000]);

      await vi.advanceTimersByTimeAsync(60_000);
      expect(fetches).toHaveLength(3);
    });
  });

  describe("앱 전체 거래소", () => {
    const inVenue = (venue: Venue, symbol: SymbolCode, price: number): Quote => ({ ...quote(symbol, price), venue });

    test("거래소를 바꾸면 줄 값을 비우고 새 거래소로 watch와 REST를 다시 보낸다", async () => {
      const { book, watches, watchVenues, fetches, price, realtimeIn } = setup();
      book.lease(["005930", "000660"]);
      await settle();
      expect(watchVenues).toEqual(["combined"]);
      expect(fetches.map((f) => f.venue)).toEqual(["combined"]);
      fetches[0]!.resolve([inVenue("combined", "005930", 71_000)]);
      await settle();

      book.setVenue("krx");
      expect(price("005930")).toBeUndefined();
      expect(watches).toEqual([["005930", "000660"], ["005930", "000660"]]);
      expect(watchVenues).toEqual(["combined", "krx"]);
      expect(fetches.map((f) => [f.symbols, f.venue])).toEqual([[["005930", "000660"], "combined"], [["005930", "000660"], "krx"]]);
      fetches[1]!.resolve([inVenue("krx", "005930", 70_500)]);
      await settle();
      expect(price("005930")).toBe(70_500);
      realtimeIn("krx", inVenue("krx", "005930", 70_600));
      expect(price("005930")).toBe(70_600);
    });

    test("같은 거래소를 다시 알리면 아무것도 보내지 않는다", async () => {
      const { book, watches, fetches, price } = setup();
      book.lease(["005930"]);
      await settle();
      fetches[0]!.resolve([quote("005930", 71_000, "polled")]);
      await settle();
      book.setVenue("combined");
      await settle();
      expect(watches).toHaveLength(1);
      expect(fetches).toHaveLength(1);
      expect(price("005930")).toBe(71_000);
    });

    test("거래소를 바꾼 뒤 늦게 온 옛 거래소의 REST 응답은 쓰지 않는다", async () => {
      const { book, fetches, price } = setup();
      book.lease(["005930"]);
      await settle();
      book.setVenue("nxt");
      fetches[0]!.resolve([inVenue("combined", "005930", 71_000)]);
      await settle();
      expect(price("005930")).toBeUndefined();
      fetches[1]!.resolve([inVenue("nxt", "005930", 70_000)]);
      await settle();
      expect(price("005930")).toBe(70_000);
    });

    test("거래소를 바꾼 뒤 늦게 온 옛 거래소의 실시간 시세는 쓰지 않는다", async () => {
      const { book, fetches, price, realtimeIn } = setup();
      book.lease(["005930"]);
      await settle();
      book.setVenue("krx");
      realtimeIn("combined", inVenue("combined", "005930", 71_000));
      expect(price("005930")).toBeUndefined();
      realtimeIn("krx", inVenue("krx", "005930", 70_500));
      expect(price("005930")).toBe(70_500);
      fetches[1]!.resolve([inVenue("krx", "005930", 70_000)]);
      await settle();
      expect(price("005930")).toBe(70_500);
    });

    test("거래소를 바꾸면 서버가 이미 알린 실시간 아님은 값 없이 남는다", async () => {
      const { book, emit } = setup();
      book.lease(["005930"]);
      await settle();
      emit({ type: "watch_limited", symbols: ["005930"] });
      book.setVenue("krx");
      expect(book.get("005930")).toEqual({ quote: undefined, limited: true, stale: true });
    });

    test("보는 종목이 없을 때 바꾼 거래소는 다음에 종목이 들어올 때 쓴다", async () => {
      const { book, watches, watchVenues, fetches } = setup();
      book.setVenue("nxt");
      await settle();
      expect(watches).toEqual([]);
      book.lease(["005930"]);
      await settle();
      expect(watchVenues).toEqual(["nxt"]);
      expect(fetches.map((f) => f.venue)).toEqual(["nxt"]);
    });

    test("거래소를 바꾼 뒤 실패한 옛 조회의 재시도는 새 거래소 조회를 건드리지 않는다", async () => {
      const { book, fetches } = setup();
      book.lease(["005930"]);
      await settle();
      book.setVenue("krx");
      fetches[0]!.reject(new ApiRequestError("network", "서버에 연결하지 못했습니다"));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(fetches.map((f) => f.venue)).toEqual(["combined", "krx"]);
    });
  });

  describe("옛 시세와 앞자리 재조회", () => {
    const LIVE: Connection = { socket: "open", status: { realtime: "live", since: 1_000, backfilling: false } };
    const RECONNECTING: Connection = { socket: "open", status: { realtime: "reconnecting", since: 2_000, backfilling: false } };

    test("watch_limited에서 돌아오면 앞자리 종목만 REST를 한 번 다시 부르고, 새 시세가 올 때까지 stale을 유지한다", async () => {
      const { book, fetches, realtime, emit } = setup();
      book.lease(["035420"]);
      book.lease(["000660"], { front: true });
      await settle();
      realtime(quote("000660", 185_000), quote("035420", 200_000));
      expect(book.get("000660").stale).toBe(false);

      emit({ type: "watch_limited", symbols: ["000660", "035420"] });
      expect(book.get("000660")).toEqual({ quote: quote("000660", 185_000), limited: true, stale: true });
      expect(book.get("035420")).toEqual({ quote: quote("035420", 200_000), limited: true, stale: true });

      emit({ type: "watch_limited", symbols: [] });
      expect(book.get("000660")).toEqual({ quote: quote("000660", 185_000), limited: false, stale: true });
      expect(book.get("035420")).toEqual({ quote: quote("035420", 200_000), limited: false, stale: true });
      expect(fetches.map((f) => f.symbols)).toEqual([["000660", "035420"], ["000660"]]);

      fetches[1]!.resolve([quote("000660", 187_000, "polled")]);
      await settle();
      expect(book.get("000660")).toEqual({ quote: quote("000660", 187_000, "polled"), limited: false, stale: false });
    });

    test("브라우저 소켓이 끊겼다 이어지면 앞자리 종목만 한 번 다시 조회하고, 응답 전 실시간 시세가 오면 그 값을 지킨다", async () => {
      const { book, fetches, realtime, emit, setConnection } = setup();
      book.lease(["035420"]);
      book.lease(["000660"], { front: true });
      await settle();
      realtime(quote("000660", 185_000), quote("035420", 200_000));

      setConnection({ socket: "closed" });
      expect(book.get("000660").stale).toBe(true);
      expect(book.get("035420").stale).toBe(true);

      setConnection(LIVE);
      emit({ type: "resync" });
      expect(fetches.map((f) => f.symbols)).toEqual([["000660", "035420"], ["000660"]]);
      expect(book.get("000660").stale).toBe(true);

      realtime(quote("000660", 188_000));
      expect(book.get("000660")).toEqual({ quote: quote("000660", 188_000), limited: false, stale: false });
      fetches[1]!.resolve([quote("000660", 187_000, "polled")]);
      await settle();
      expect(book.get("000660").quote?.price).toBe(188_000);
    });

    test("증권사 실시간이 live가 아니면 stale이고, live로 돌아오면 앞자리 종목을 한 번 다시 조회한다", async () => {
      const { book, fetches, realtime, setConnection } = setup();
      book.lease(["000660"], { front: true });
      await settle();
      realtime(quote("000660", 185_000));

      setConnection(RECONNECTING);
      expect(book.get("000660")).toEqual({ quote: quote("000660", 185_000), limited: false, stale: true });

      setConnection(LIVE);
      expect(fetches.map((f) => f.symbols)).toEqual([["000660"], ["000660"]]);
      fetches[1]!.resolve([quote("000660", 187_000, "polled")]);
      await settle();
      expect(book.get("000660")).toEqual({ quote: quote("000660", 187_000, "polled"), limited: false, stale: false });
    });

    test("이미 stale인 일반 종목에 앞자리 lease가 붙으면 그 종목을 한 번 다시 조회한다", async () => {
      const { book, fetches, realtime, setConnection } = setup();
      book.lease(["000660"]);
      await settle();
      realtime(quote("000660", 185_000));
      setConnection(RECONNECTING);
      setConnection(LIVE);
      expect(fetches).toHaveLength(1);
      expect(book.get("000660").stale).toBe(true);

      book.lease(["000660"], { front: true });
      await settle();
      expect(fetches.map((f) => f.symbols)).toEqual([["000660"], ["000660"]]);
    });
  });

  describe("거래대금 백필", () => {
    test("REST 응답 전 실시간 틱이 먼저 도착해도 뒤늦게 온 REST 거래대금을 백필하고 이후 틱에서 누적한다", async () => {
      const { book, fetches, realtime } = setup();
      book.lease(["005930"]);
      await settle();

      realtime({ ...quote("005930", 70_000, "realtime"), volume: 1_200 });
      expect(book.get("005930").quote?.tradedMillionWon).toBeUndefined();

      fetches[0]!.resolve([{ ...quote("005930", 69_000, "polled"), volume: 1_000, tradedMillionWon: 500 }]);
      await settle();

      const afterBackfill = book.get("005930").quote;
      expect(afterBackfill?.price).toBe(70_000);
      expect(afterBackfill?.volume).toBe(1_200);
      expect(afterBackfill?.tradedMillionWon).toBe(514);

      realtime({ ...quote("005930", 70_000, "realtime"), volume: 1_300 });
      expect(book.get("005930").quote?.tradedMillionWon).toBe(521);
    });

    test("REST 재시도 대기 중 거래대금 없는 실시간 틱이 와도 주식은 재시도해 거래대금을 채우고 지수는 제외한다", async () => {
      const { book, fetches, realtime } = setup();
      book.lease(["005930", "IDX:001"]);
      await settle();

      fetches[0]!.reject(new ApiRequestError("network", "offline"));
      await settle();

      realtime({ ...quote("005930", 70_000, "realtime"), volume: 1_000 }, { ...quote("IDX:001", 2_600, "realtime"), venue: null, volume: 500 });
      await vi.advanceTimersByTimeAsync(1_000);

      expect(fetches).toHaveLength(2);
      expect(fetches[1]!.symbols).toEqual(["005930"]);
      fetches[1]!.resolve([{ ...quote("005930", 70_000, "polled"), volume: 1_000, tradedMillionWon: 800 }]);
      await settle();
      expect(book.get("005930").quote?.tradedMillionWon).toBe(800);
    });

    test("동시호가 예상 시세(volume 0)가 REST보다 먼저 와도 뒤늦게 온 REST 누적 거래량과 거래대금을 백필하고 이어지는 예상 시세에서도 유지한다", async () => {
      const { book, fetches, realtime } = setup();
      book.lease(["005930"]);
      await settle();

      realtime({ ...quote("005930", 70_500, "expected"), volume: 0 });
      expect(book.get("005930").quote?.volume).toBe(0);

      fetches[0]!.resolve([{ ...quote("005930", 70_000, "polled"), volume: 1_500_000, tradedMillionWon: 105_000 }]);
      await settle();

      const afterBackfill = book.get("005930").quote;
      expect(afterBackfill?.source).toBe("expected");
      expect(afterBackfill?.price).toBe(70_500);
      expect(afterBackfill?.volume).toBe(1_500_000);
      expect(afterBackfill?.tradedMillionWon).toBe(105_000);

      realtime({ ...quote("005930", 70_800, "expected"), volume: 0 });
      expect(book.get("005930").quote?.price).toBe(70_800);
      expect(book.get("005930").quote?.volume).toBe(1_500_000);
      expect(book.get("005930").quote?.tradedMillionWon).toBe(105_000);
    });

    test("REST에 거래대금이 없어도 expected volume 0이면 실제 누적 거래량을 백필하고, 이미 0보다 큰 expected volume은 덮지 않는다", async () => {
      const { book, fetches, realtime } = setup();
      book.lease(["005930", "000660"]);
      await settle();

      realtime(
        { ...quote("005930", 70_500, "expected"), volume: 0 },
        { ...quote("000660", 181_000, "expected"), volume: 2_000_000 },
      );

      fetches[0]!.resolve([
        { ...quote("005930", 70_000, "polled"), volume: 1_200_000 },
        { ...quote("000660", 180_000, "polled"), volume: 1_900_000 },
      ]);
      await settle();

      expect(book.get("005930").quote?.volume).toBe(1_200_000);
      expect(book.get("005930").quote?.tradedMillionWon).toBeUndefined();
      expect(book.get("000660").quote?.volume).toBe(2_000_000);
    });

    test("REST 응답도 volume 0이면 expected 줄 참조를 그대로 유지한다", async () => {
      const { book, fetches, realtime } = setup();
      book.lease(["005930"]);
      await settle();

      realtime({ ...quote("005930", 70_500, "expected"), volume: 0 });
      const before = book.get("005930");
      let notified = 0;
      book.subscribe("005930", () => { notified += 1; });

      fetches[0]!.resolve([{ ...quote("005930", 70_000, "polled"), volume: 0 }]);
      await settle();

      expect(book.get("005930")).toBe(before);
      expect(notified).toBe(0);
    });

    test("REST 재시도 대기 중 expected volume 0이 와도 재시도해 실제 거래량을 백필한다", async () => {
      const { book, fetches, realtime } = setup();
      book.lease(["005930"]);
      await settle();

      fetches[0]!.reject(new ApiRequestError("network", "offline"));
      await settle();

      realtime({ ...quote("005930", 70_500, "expected"), volume: 0, tradedMillionWon: 100 });
      await vi.advanceTimersByTimeAsync(1_000);

      expect(fetches).toHaveLength(2);
      fetches[1]!.resolve([{ ...quote("005930", 70_000, "polled"), volume: 900_000, tradedMillionWon: 100 }]);
      await settle();
      expect(book.get("005930").quote?.volume).toBe(900_000);
    });

    test("초기 expected volume이 0이었다가 뒤따르는 expected 프레임이 실제 volume을 실어 오면 이를 반영한다", async () => {
      const { book, realtime } = setup();
      book.lease(["005930"]);
      await settle();

      realtime({ ...quote("005930", 70_500, "expected"), volume: 0 });
      expect(book.get("005930").quote?.volume).toBe(0);

      realtime({ ...quote("005930", 70_600, "expected"), volume: 450_000 });
      expect(book.get("005930").quote?.volume).toBe(450_000);

      realtime({ ...quote("005930", 70_700, "expected"), volume: 0 });
      expect(book.get("005930").quote?.volume).toBe(450_000);
    });

    test("KRX·NXT REST 뒤 volume 0 실시간 현재가가 와도 초기 거래소별 거래량과 거래대금을 유지한다", async () => {
      for (const venue of ["krx", "nxt"] as const) {
        const { book, fetches, realtimeIn } = setup();
        book.setVenue(venue);
        book.lease(["005930"]);
        await settle();

        fetches[0]!.resolve([{ ...quote("005930", 70_000, "polled"), venue, volume: 1_200_000, tradedMillionWon: 84_000 }]);
        await settle();

        realtimeIn(venue, { ...quote("005930", 70_500, "realtime"), venue, volume: 0 });
        expect(book.get("005930").quote).toMatchObject({
          price: 70_500,
          venue,
          volume: 1_200_000,
          tradedMillionWon: 84_000,
        });

        realtimeIn(venue, { ...quote("005930", 70_800, "realtime"), venue, volume: 0 });
        expect(book.get("005930").quote).toMatchObject({
          price: 70_800,
          venue,
          volume: 1_200_000,
          tradedMillionWon: 84_000,
        });
      }
    });

    test("KRX·NXT volume 0 실시간 현재가가 REST보다 먼저 와도 뒤늦게 온 REST 거래량·거래대금을 백필하고 재시도 대상에 유지한다", async () => {
      for (const venue of ["krx", "nxt"] as const) {
        const { book, fetches, realtimeIn } = setup();
        book.setVenue(venue);
        book.lease(["005930"]);
        await settle();

        fetches[0]!.reject(new ApiRequestError("network", "offline"));
        await settle();

        realtimeIn(venue, { ...quote("005930", 70_500, "realtime"), venue, volume: 0 });
        await vi.advanceTimersByTimeAsync(1_000);
        expect(fetches).toHaveLength(2);
        expect(fetches[1]!.symbols).toEqual(["005930"]);

        fetches[1]!.resolve([{ ...quote("005930", 70_000, "polled"), venue, volume: 950_000, tradedMillionWon: 66_500 }]);
        await settle();

        expect(book.get("005930").quote).toMatchObject({
          source: "realtime",
          price: 70_500,
          venue,
          volume: 950_000,
          tradedMillionWon: 66_500,
        });
      }
    });
  });

  describe("prime", () => {
    test("보이는 범위 밖 종목은 실시간 구독 없이 REST로 stale 값을 미리 채우고, 범위에 들어오면 REST로 새로 고친다", async () => {
      const { book, watches, fetches, price } = setup();
      book.lease(["005930"]);
      book.prime(["005930", "000660", "035420"]);
      await settle();
      expect(watches).toEqual([["005930"]]);
      expect(fetches.map((f) => f.symbols)).toEqual([["005930"], ["000660", "035420"]]);

      fetches[1]!.resolve([quote("000660", 180_000, "polled"), quote("035420", 200_000, "polled")]);
      await settle();
      expect(book.get("000660")).toEqual({ quote: quote("000660", 180_000, "polled"), limited: false, stale: true });

      book.lease(["000660"]);
      await settle();
      expect(watches.at(-1)).toEqual(["005930", "000660"]);
      expect(fetches.map((f) => f.symbols).at(-1)).toEqual(["000660"]);
      fetches.at(-1)!.resolve([quote("000660", 181_000, "polled")]);
      await settle();
      expect(book.get("000660")).toEqual({ quote: quote("000660", 181_000, "polled"), limited: false, stale: false });
      expect(price("035420")).toBe(200_000);
    });

    test("늦게 온 prime 응답은 실시간 값을 덮지 않는다", async () => {
      const { book, fetches, price, realtime } = setup();
      book.prime(["005930"]);
      await settle();
      book.lease(["005930"]);
      await settle();
      realtime(quote("005930", 72_000));
      fetches[0]!.resolve([quote("005930", 70_000, "polled")]);
      await settle();
      expect(price("005930")).toBe(72_000);
      expect(book.get("005930").stale).toBe(false);
    });

    test("이미 값이 있거나 묻는 중인 종목은 다시 묻지 않는다", async () => {
      const { book, fetches } = setup();
      book.prime(["005930", "000660"]);
      await settle();
      book.prime(["005930", "000660", "035420"]);
      await settle();
      expect(fetches.map((f) => f.symbols)).toEqual([["005930", "000660"], ["035420"]]);
      fetches[0]!.resolve([quote("005930", 71_000, "polled"), quote("000660", 180_000, "polled")]);
      await settle();
      book.lease(["IDX:001"]);
      await settle();
      expect(fetches.map((f) => f.symbols).at(-1)).toEqual(["IDX:001"]);
    });

    test("거래소를 바꾸면 범위 밖 종목도 새 거래소로 다시 채우고, 옛 거래소 응답은 버린다", async () => {
      const { book, fetches, price } = setup();
      book.prime(["000660"]);
      await settle();
      book.setVenue("krx");
      expect(fetches.map((f) => [f.venue, f.symbols])).toEqual([["combined", ["000660"]], ["krx", ["000660"]]]);
      fetches[0]!.resolve([quote("000660", 180_000, "polled")]);
      await settle();
      expect(price("000660")).toBeUndefined();
      fetches[1]!.resolve([{ ...quote("000660", 179_500, "polled"), venue: "krx" }]);
      await settle();
      expect(price("000660")).toBe(179_500);
    });

    test("실패한 prime은 retry 규칙대로 아직 비어 있는 종목만 다시 묻는다", async () => {
      const { book, fetches } = setup();
      book.prime(["005930", "000660"]);
      await settle();
      book.lease(["005930"]);
      await settle();
      fetches[0]!.reject(new ApiRequestError("network", "서버에 연결하지 못했습니다"));
      await vi.advanceTimersByTimeAsync(1_000);
      expect(fetches.map((f) => f.symbols)).toEqual([["005930", "000660"], ["005930"], ["000660"]]);
    });

    test("재시도까지 실패한 prime 종목은 같은 거래소에서 목록이 다시 맞춰져도 또 묻지 않는다", async () => {
      const { book, fetches } = setup();
      const network = new ApiRequestError("network", "서버에 연결하지 못했습니다");
      book.prime(["000660"]);
      await settle();
      fetches[0]!.reject(network);
      await vi.advanceTimersByTimeAsync(1_000);
      fetches[1]!.reject(network);
      await vi.advanceTimersByTimeAsync(2_000);
      fetches[2]!.reject(network);
      await vi.advanceTimersByTimeAsync(10_000);
      book.lease(["005930"]);
      await settle();
      expect(fetches.map((f) => f.symbols)).toEqual([["000660"], ["000660"], ["000660"], ["005930"]]);
    });

    test("재시도를 기다리는 동안 prime이 풀렸다가 다시 잡히면 비어 있는 종목을 다시 묻는다", async () => {
      const { book, fetches, price } = setup();
      const release = book.prime(["000660"]);
      await settle();
      fetches[0]!.reject(new ApiRequestError("network", "서버에 연결하지 못했습니다"));
      release();
      await vi.advanceTimersByTimeAsync(1_000);
      book.prime(["000660"]);
      await settle();
      expect(fetches).toHaveLength(2);
      fetches[1]!.resolve([quote("000660", 180_000, "polled")]);
      await settle();
      expect(price("000660")).toBe(180_000);
    });

    test("lease 중이라 버린 prime 응답의 종목은 lease 응답 전에 범위를 벗어나면 다시 prime한다", async () => {
      const { book, fetches, price } = setup();
      book.prime(["005930", "000660", "035420"]);
      let release = book.lease(["005930"]);
      await settle();
      release();
      release = book.lease(["000660"]);
      await settle();
      fetches[1]!.resolve([quote("000660", 180_000, "polled"), quote("035420", 200_000, "polled")]);
      await settle();
      release();
      book.lease(["035420"]);
      await settle();
      fetches[2]!.resolve([quote("000660", 181_000, "polled")]);
      await settle();
      expect(fetches.map((f) => f.symbols).at(-1)).toEqual(["000660"]);
      fetches.at(-1)!.resolve([quote("000660", 182_000, "polled")]);
      await settle();
      expect(price("000660")).toBe(182_000);
    });

    test("풀린 prime은 다음 거래소 변경에서 다시 부르지 않는다", async () => {
      const { book, fetches } = setup();
      const release = book.prime(["000660"]);
      await settle();
      release();
      book.setVenue("krx");
      expect(fetches).toHaveLength(1);
    });
  });

  describe("tier 우선순위와 중복 제거", () => {
    test("watch(front)→watch→heatmap 순으로 정렬하고 같은 종목은 가장 높은 tier 1개로 합친다", async () => {
      const { book, watches, watchTiers, fetches } = setup();
      book.lease(["005930", "035420"], { tier: "heatmap" });
      book.lease(["035420", "005380"], { tier: "watch" });
      book.lease(["051910"], { front: true });
      await settle();

      expect(watches).toEqual([["051910", "035420", "005380", "005930"]]);
      expect(Object.fromEntries(watchTiers[0]!)).toEqual({
        "051910": "watch",
        "035420": "watch",
        "005380": "watch",
        "005930": "heatmap",
      });
      expect(fetches[0]!.symbols).toEqual(["051910", "035420", "005380", "005930"]);
    });

    test("종목 순서는 같고 tier만 바뀌어도 setWatch를 다시 호출하고 거래소 변경 시에도 tiers를 유지한다", async () => {
      const { book, watches, watchTiers, fetches } = setup();
      const releaseHeat = book.lease(["005930"], { tier: "heatmap" });
      await settle();
      expect(Object.fromEntries(watchTiers.at(-1)!)).toEqual({ "005930": "heatmap" });

      const releaseWatch = book.lease(["005930"], { tier: "watch" });
      await settle();
      expect(watches).toEqual([["005930"], ["005930"]]);
      expect(Object.fromEntries(watchTiers.at(-1)!)).toEqual({ "005930": "watch" });
      expect(fetches).toHaveLength(1);

      book.setVenue("krx");
      expect(Object.fromEntries(watchTiers.at(-1)!)).toEqual({ "005930": "watch" });

      releaseWatch();
      await settle();
      expect(Object.fromEntries(watchTiers.at(-1)!)).toEqual({ "005930": "heatmap" });
      releaseHeat();
    });
  });

  describe("기준가 없는 실시간 틱 병합", () => {
    test("REST 기준가가 먼저 있으면 withoutPreviousClose 틱이 가격을 갱신하고 등락·등락률·거래량·거래대금을 유지·재계산한다", async () => {
      const { book, fetches, emit } = setup();
      book.lease(["005930"]);
      await settle();

      fetches[0]!.resolve([
        {
          symbol: "005930",
          price: 70_000,
          change: 1_000,
          changeRate: (1_000 / 69_000) * 100,
          volume: 1_000_000,
          tradedMillionWon: 70_000,
          t: 1_000,
          source: "polled",
          venue: "combined",
        },
      ]);
      await settle();

      emit({
        type: "quotes",
        venue: "combined",
        quotes: [{ symbol: "005930", price: 72_500, change: 0, changeRate: 0, volume: 0, t: 1_005, source: "realtime", venue: "combined" }],
        withoutPreviousClose: ["005930"],
      });

      expect(book.get("005930").quote).toEqual({
        symbol: "005930",
        price: 72_500,
        change: 3_500,
        changeRate: (3_500 / 69_000) * 100,
        volume: 1_000_000,
        tradedMillionWon: 70_000,
        t: 1_005,
        source: "realtime",
        venue: "combined",
      });

      emit({
        type: "quotes",
        venue: "combined",
        quotes: [{ symbol: "005930", price: 71_000, change: 0, changeRate: 0, volume: 0, t: 1_010, source: "realtime", venue: "combined" }],
        withoutPreviousClose: ["005930"],
      });

      expect(book.get("005930").quote).toEqual({
        symbol: "005930",
        price: 71_000,
        change: 2_000,
        changeRate: (2_000 / 69_000) * 100,
        volume: 1_000_000,
        tradedMillionWon: 70_000,
        t: 1_010,
        source: "realtime",
        venue: "combined",
      });
    });

    test("withoutPreviousClose 틱이 REST보다 먼저 와도 뒤늦은 REST 기준가로 등락·등락률·거래량을 백필한다", async () => {
      const { book, fetches, emit } = setup();
      book.lease(["005930"]);
      await settle();

      emit({
        type: "quotes",
        venue: "combined",
        quotes: [{ symbol: "005930", price: 72_500, change: 0, changeRate: 0, volume: 0, t: 1_005, source: "realtime", venue: "combined" }],
        withoutPreviousClose: ["005930"],
      });
      emit({
        type: "quotes",
        venue: "combined",
        quotes: [{ symbol: "005930", price: 73_000, change: 0, changeRate: 0, volume: 0, t: 1_006, source: "realtime", venue: "combined" }],
        withoutPreviousClose: ["005930"],
      });
      expect(book.get("005930").quote).toMatchObject({ price: 73_000, change: 0, changeRate: 0, volume: 0 });

      fetches[0]!.resolve([
        {
          symbol: "005930",
          price: 70_000,
          change: 1_000,
          changeRate: (1_000 / 69_000) * 100,
          volume: 1_000_000,
          tradedMillionWon: 70_000,
          t: 1_000,
          source: "polled",
          venue: "combined",
        },
      ]);
      await settle();

      expect(book.get("005930").quote).toEqual({
        symbol: "005930",
        price: 73_000,
        change: 4_000,
        changeRate: (4_000 / 69_000) * 100,
        volume: 1_000_000,
        tradedMillionWon: 70_000,
        t: 1_006,
        source: "realtime",
        venue: "combined",
      });

      emit({
        type: "quotes",
        venue: "combined",
        quotes: [{ symbol: "005930", price: 73_500, change: 0, changeRate: 0, volume: 0, t: 1_007, source: "realtime", venue: "combined" }],
        withoutPreviousClose: ["005930"],
      });
      expect(book.get("005930").quote).toMatchObject({
        price: 73_500,
        change: 4_500,
        changeRate: (4_500 / 69_000) * 100,
        volume: 1_000_000,
        tradedMillionWon: 70_000,
      });
    });
  });

  describe("당일 시고저 병합과 확장", () => {
    test("OHLC 없는 실시간 체결 틱은 기준 시가를 유지하고 체결가로 고가·저가를 확장한다", async () => {
      const { book, fetches, realtime } = setup();
      book.lease(["005930"]);
      await settle();

      fetches[0]!.resolve([
        {
          ...quote("005930", 70_500, "polled"),
          volume: 1_000,
          tradedMillionWon: 70,
          open: 70_000,
          high: 71_000,
          low: 69_500,
        },
      ]);
      await settle();

      realtime({ ...quote("005930", 72_000, "realtime"), volume: 1_100 });
      expect(book.get("005930").quote).toMatchObject({
        price: 72_000,
        open: 70_000,
        high: 72_000,
        low: 69_500,
      });

      realtime({ ...quote("005930", 69_000, "realtime"), volume: 1_200 });
      expect(book.get("005930").quote).toMatchObject({
        price: 69_000,
        open: 70_000,
        high: 72_000,
        low: 69_000,
      });

      realtime({ ...quote("005930", 71_500, "realtime"), volume: 1_300, open: 70_100, high: 72_500, low: 68_900 });
      expect(book.get("005930").quote).toMatchObject({
        price: 71_500,
        open: 70_100,
        high: 72_500,
        low: 68_900,
      });
    });

    test("예상 시세나 volume 0 틱은 기존 시고저를 유지하되 고가·저가를 확장하지 않는다", async () => {
      const { book, fetches, realtime } = setup();
      book.lease(["005930"]);
      await settle();

      fetches[0]!.resolve([
        {
          ...quote("005930", 70_500, "polled"),
          volume: 1_000,
          tradedMillionWon: 70,
          open: 70_000,
          high: 71_000,
          low: 69_500,
        },
      ]);
      await settle();

      realtime({ ...quote("005930", 75_000, "expected"), volume: 0 });
      expect(book.get("005930").quote).toMatchObject({
        source: "expected",
        price: 75_000,
        open: 70_000,
        high: 71_000,
        low: 69_500,
      });

      realtime({ ...quote("005930", 65_000, "realtime"), volume: 0 });
      expect(book.get("005930").quote).toMatchObject({
        price: 65_000,
        open: 70_000,
        high: 71_000,
        low: 69_500,
      });
    });

    test("OHLC가 없는 실시간 틱이 REST보다 먼저 와도 뒤늦은 REST 시고저를 백필하고 체결가로 확장하며, OHLC 부재만으로 재시도하지 않는다", async () => {
      const { book, fetches, realtime } = setup();
      book.lease(["005930", "000660"]);
      await settle();

      realtime({ ...quote("005930", 72_500, "realtime"), volume: 1_200, tradedMillionWon: 85 });
      fetches[0]!.resolve([
        { ...quote("005930", 70_500, "polled"), volume: 1_000, tradedMillionWon: 70, open: 70_000, high: 71_000, low: 69_500 },
        { ...quote("000660", 180_000, "polled"), volume: 0, tradedMillionWon: 0 },
      ]);
      await settle();

      expect(book.get("005930").quote).toMatchObject({
        price: 72_500,
        open: 70_000,
        high: 72_500,
        low: 69_500,
      });
      expect(book.get("000660").quote?.open).toBeUndefined();

      await vi.advanceTimersByTimeAsync(60_000);
      expect(fetches).toHaveLength(1);
    });

    test("KST 날짜가 바뀐 뒤 들어온 시고저 없는 틱은 전날 시고저와 거래대금을 이어받지 않는다", async () => {
      const { book, fetches, realtime } = setup();
      book.lease(["005930"]);
      await settle();

      const yesterday = 1_760_000_000;
      const nextKstDay = yesterday + 86_400;
      fetches[0]!.resolve([
        {
          ...quote("005930", 70_500, "polled"),
          t: yesterday,
          volume: 1_000,
          tradedMillionWon: 70,
          open: 70_000,
          high: 71_000,
          low: 69_500,
        },
      ]);
      await settle();

      realtime({ ...quote("005930", 71_200, "expected"), t: nextKstDay, volume: 0 });
      const nextDayQuote = book.get("005930").quote;
      expect(nextDayQuote?.price).toBe(71_200);
      expect(nextDayQuote?.tradedMillionWon).toBeUndefined();
      expect(nextDayQuote?.open).toBeUndefined();
      expect(nextDayQuote?.high).toBeUndefined();
      expect(nextDayQuote?.low).toBeUndefined();
    });
  });
});

describe("liveOrFetchedQuoteOf", () => {
  const quoteAt = (price: number): Quote => ({ symbol: "005930", price, change: 0, changeRate: 0, volume: 1, t: 1, source: "polled", venue: "combined" });

  test("실시간 시세, 받아 온 시세, 끊긴 시세 순서로 고른다", () => {
    const [held, fetched] = [quoteAt(70_000), quoteAt(71_000)];
    expect(liveOrFetchedQuoteOf({ quote: held, limited: false, stale: false }, fetched)).toBe(held);
    expect(liveOrFetchedQuoteOf({ quote: held, limited: false, stale: true }, fetched)).toBe(fetched);
    expect(liveOrFetchedQuoteOf({ quote: held, limited: false, stale: true }, undefined)).toBe(held);
    expect(liveOrFetchedQuoteOf(undefined, undefined)).toBeUndefined();
  });
});

describe("liveQuoteOf", () => {
  const live = quote("005930", 70_100);
  test("실시간으로 이어지는 줄만 값을 돌려준다", () => {
    expect(liveQuoteOf({ quote: live, limited: false, stale: false })).toBe(live);
    expect(liveQuoteOf({ quote: live, limited: false, stale: true })).toBeUndefined();
    expect(liveQuoteOf({ quote: live, limited: true, stale: true })).toBeUndefined();
    expect(liveQuoteOf({ quote: undefined, limited: false, stale: false })).toBeUndefined();
  });
});
