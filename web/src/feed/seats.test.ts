import { describe, expect, test } from "vitest";
import type { VenueBookWant } from "../vault/protocol";
import { SEATS_PER_KEY } from "../vault-client/directFeedCopy";
import { MAX_WANTED_SYMBOLS, SeatWants, WANT_DEBOUNCE_MS, WANT_PRIORITY } from "./seats";
import { wantedSymbols } from "../vault/symbolDemand";

function rig() {
  const sent: (readonly string[])[] = [];
  const held: (readonly string[])[] = [];
  const windows: number[] = [];
  const books: (readonly string[])[] = [];
  const venueBooks: (readonly VenueBookWant[])[] = [];
  const timers: { at: number; run: () => void; live: boolean }[] = [];
  let now = 0;
  const wants = new SeatWants((demand) => {
    sent.push(wantedSymbols(demand));
    held.push(demand.held);
    windows.push(demand.windows.length);
    books.push(demand.books);
    venueBooks.push(demand.venueBooks);
  }, {
    setTimer: (run, ms) => {
      const timer = { at: now + ms, run, live: true };
      timers.push(timer);
      return timer;
    },
    clearTimer: (handle) => ((handle as { live: boolean }).live = false),
  });
  const advance = (ms: number) => {
    now += ms;
    for (const timer of timers) if (timer.live && timer.at <= now) {
      timer.live = false;
      timer.run();
    }
  };
  return { wants, sent, held, windows, books, venueBooks, advance };
}

describe("원하는 종목 목록", () => {
  test("주문창·호가창, 체결창, 차트, 프로그램·거래원 순서로 줄 세우고 같은 순위는 먼저 연 것이 앞선다", () => {
    const r = rig();
    r.wants.add("000001", WANT_PRIORITY.other);
    r.wants.add("000002", WANT_PRIORITY.bars);
    r.wants.add("000003", WANT_PRIORITY.trades);
    r.wants.add("000004", WANT_PRIORITY.book);
    r.wants.add("000005", WANT_PRIORITY.trades);
    r.advance(WANT_DEBOUNCE_MS);
    expect(r.sent).toEqual([["000004", "000003", "000005", "000002", "000001"]]);
  });

  test("한 종목은 가장 높은 순위로 한 번만 센다", () => {
    const r = rig();
    r.wants.add("005930", WANT_PRIORITY.other);
    r.wants.add("005930", WANT_PRIORITY.book);
    r.wants.add("000660", WANT_PRIORITY.trades);
    expect(r.wants.list()).toEqual(["005930", "000660"]);
  });

  test("50ms 안의 변경은 한 번으로 묶고, 같은 목록이면 다시 보내지 않는다", () => {
    const r = rig();
    r.wants.add("005930", WANT_PRIORITY.book);
    r.advance(WANT_DEBOUNCE_MS - 1);
    r.wants.add("000660", WANT_PRIORITY.book);
    r.advance(1);
    expect(r.sent).toEqual([["005930", "000660"]]);
    const stop = r.wants.add("035420", WANT_PRIORITY.book);
    stop();
    r.advance(WANT_DEBOUNCE_MS);
    expect(r.sent).toHaveLength(1);
  });

  test("1,000개를 넘으면 낮은 순위부터 자른다", () => {
    const r = rig();
    for (let index = 0; index < MAX_WANTED_SYMBOLS; index++) r.wants.add(String(index).padStart(6, "0"), WANT_PRIORITY.other);
    r.wants.add("999999", WANT_PRIORITY.book);
    r.advance(WANT_DEBOUNCE_MS);
    expect(r.sent[0]).toHaveLength(MAX_WANTED_SYMBOLS);
    expect(r.sent[0]![0]).toBe("999999");
    expect(r.sent[0]).not.toContain("000999");
  });

  test("구독을 해지하면 목록에서 빠지고, 다른 구독이 같은 종목을 쥐면 남는다", () => {
    const r = rig();
    const first = r.wants.add("005930", WANT_PRIORITY.book);
    const second = r.wants.add("005930", WANT_PRIORITY.trades);
    r.advance(WANT_DEBOUNCE_MS);
    first();
    second();
    r.advance(WANT_DEBOUNCE_MS);
    expect(r.sent).toEqual([["005930"], []]);
    second();
    r.advance(WANT_DEBOUNCE_MS);
    expect(r.sent).toHaveLength(2);
  });

  test("엔진이 받지 않는 모양의 종목 코드는 목록에 넣지 않는다", () => {
    const r = rig();
    r.wants.add("lower", WANT_PRIORITY.book);
    r.wants.add("TOO-LONG-CODE-XX", WANT_PRIORITY.book);
    r.wants.add("005930", WANT_PRIORITY.book);
    expect(r.wants.list()).toEqual(["005930"]);
  });

  test("창 10개·관심 200개는 창→관심 순으로 줄 세워 앞 198개가 직결 좌석을 차지하고 나머지 12개는 관심 끝 12개다", () => {
    const r = rig();
    const sym = (n: number) => String(n).padStart(6, "0");
    const windowSymbols = Array.from({ length: 10 }, (_, i) => sym(i));
    const watchSymbols = Array.from({ length: 200 }, (_, i) => sym(100 + i));

    for (const symbol of watchSymbols) r.wants.add(symbol, WANT_PRIORITY.watch);
    const windowPriorities = [WANT_PRIORITY.book, WANT_PRIORITY.trades, WANT_PRIORITY.bars, WANT_PRIORITY.other] as const;
    windowSymbols.forEach((symbol, index) => r.wants.add(symbol, windowPriorities[index % windowPriorities.length]!));

    const ordered = r.wants.list();
    expect(ordered).toHaveLength(210);
    expect(new Set(ordered.slice(0, 10))).toEqual(new Set(windowSymbols));
    expect(ordered.slice(10)).toEqual(watchSymbols);

    const seated = ordered.slice(0, SEATS_PER_KEY);
    const overflow = ordered.slice(SEATS_PER_KEY);
    expect(seated).toHaveLength(198);
    expect(seated.slice(10)).toEqual(watchSymbols.slice(0, 188));
    expect(overflow).toEqual(watchSymbols.slice(188));
  });

  test("같은 종목이 창·관심에 겹치면 창 순위로 1좌석만 차지해 관심 종목 하나가 더 198좌석에 들어간다", () => {
    const r = rig();
    const sym = (n: number) => String(n).padStart(6, "0");
    const shared = sym(0);
    r.wants.add(shared, WANT_PRIORITY.book);
    r.wants.add(shared, WANT_PRIORITY.trades);
    r.wants.add(shared, WANT_PRIORITY.bars);
    r.wants.add(shared, WANT_PRIORITY.watch);
    for (let i = 1; i < 10; i++) r.wants.add(sym(i), WANT_PRIORITY.other);
    for (let i = 0; i < 149; i++) r.wants.add(sym(100 + i), WANT_PRIORITY.watch);
    for (let i = 0; i < 40; i++) r.wants.add(sym(300 + i), WANT_PRIORITY.watch);

    const ordered = r.wants.list();
    expect(ordered).toHaveLength(199);
    expect(ordered[0]).toBe(shared);
    expect(ordered.filter((symbol) => symbol === shared)).toHaveLength(1);
    const seated = ordered.slice(0, SEATS_PER_KEY);
    expect(seated).toContain(sym(338));
    expect(ordered.slice(SEATS_PER_KEY)).toEqual([sym(339)]);
  });

  test("창이 놓은 종목은 최근에 놓은 순서로 붙잡아 두고 다시 열면 원하는 목록으로 돌아온다", () => {
    const r = rig();
    const closeFirst = r.wants.add("000001", WANT_PRIORITY.book);
    const closeSecond = r.wants.add("000002", WANT_PRIORITY.trades);
    r.wants.add("000003", WANT_PRIORITY.watch);
    r.advance(WANT_DEBOUNCE_MS);
    closeFirst();
    r.advance(WANT_DEBOUNCE_MS);
    closeSecond();
    r.advance(WANT_DEBOUNCE_MS);
    expect([r.sent.at(-1), r.held.at(-1)]).toEqual([["000003"], ["000002", "000001"]]);
    r.advance(24 * 60 * 60_000);
    expect(r.sent).toHaveLength(3);
    r.wants.add("000001", WANT_PRIORITY.book);
    r.advance(WANT_DEBOUNCE_MS);
    expect([r.sent.at(-1), r.held.at(-1)]).toEqual([["000001", "000003"], ["000002"]]);
  });

  test("원하는 종목과 붙잡아 둔 종목을 합쳐 1000종목을 넘으면 놓은 지 오래된 것부터 버린다", () => {
    const r = rig();
    const sym = (n: number) => String(n).padStart(6, "0");
    const closeOld = r.wants.add(sym(1), WANT_PRIORITY.watch);
    r.advance(WANT_DEBOUNCE_MS);
    closeOld();
    r.advance(WANT_DEBOUNCE_MS);
    const closeNew = r.wants.add(sym(2), WANT_PRIORITY.watch);
    r.advance(WANT_DEBOUNCE_MS);
    closeNew();
    for (let n = 0; n < MAX_WANTED_SYMBOLS - 1; n++) r.wants.add(sym(10 + n), WANT_PRIORITY.watch);
    r.advance(WANT_DEBOUNCE_MS);
    expect(r.sent.at(-1)).toHaveLength(MAX_WANTED_SYMBOLS - 1);
    expect(r.held.at(-1)).toEqual([sym(2)]);
  });

  test("작업 영역 창의 종목은 보지 않아도 보이는 관심종목보다 앞에 두고, 창이 작업 영역에서 빠지면 붙잡아 둔 종목이 된다", () => {
    const r = rig();
    r.wants.keepWorkspace({ windows: [{ symbol: "000010", priority: WANT_PRIORITY.other }, { symbol: "000020", priority: WANT_PRIORITY.book }], watched: [] });
    r.wants.add("000001", WANT_PRIORITY.watch);
    r.wants.add("000002", WANT_PRIORITY.trades);
    r.advance(WANT_DEBOUNCE_MS);
    expect([r.sent.at(-1), r.windows.at(-1)]).toEqual([["000020", "000002", "000010", "000001"], 3]);
    r.wants.keepWorkspace({ windows: [], watched: [] });
    r.advance(WANT_DEBOUNCE_MS);
    expect([r.sent.at(-1), r.held.at(-1), r.windows.at(-1)]).toEqual([["000002", "000001"], ["000020", "000010"], 1]);
  });

  test("화면 밖으로 나간 작업 영역 관심종목은 더 늦게 닫은 창의 종목보다 앞에 붙잡아 둔다", () => {
    const r = rig();
    r.wants.keepWorkspace({ windows: [], watched: ["000001"] });
    const scrollAway = r.wants.add("000001", WANT_PRIORITY.watch);
    const close = r.wants.add("000002", WANT_PRIORITY.book);
    r.advance(WANT_DEBOUNCE_MS);
    scrollAway();
    r.advance(WANT_DEBOUNCE_MS);
    close();
    r.advance(WANT_DEBOUNCE_MS);
    expect(r.held.at(-1)).toEqual(["000001", "000002"]);
  });

  test("호가 순위 종목만 books 목록으로 따로 전달하고, 호가창을 닫아 체결만 남으면 books가 비어 다시 전송한다", () => {
    const r = rig();
    const stopBook = r.wants.add("005930", WANT_PRIORITY.book);
    r.wants.add("005930", WANT_PRIORITY.trades);
    r.wants.add("000660", WANT_PRIORITY.watch);
    r.advance(WANT_DEBOUNCE_MS);
    expect(r.sent.at(-1)).toEqual(["005930", "000660"]);
    expect(r.books.at(-1)).toEqual(["005930"]);

    stopBook();
    r.advance(WANT_DEBOUNCE_MS);
    expect(r.sent.at(-1)).toEqual(["005930", "000660"]);
    expect(r.books.at(-1)).toEqual([]);
  });

  test("같은 호가 종목의 거래소를 KRX→NXT→통합으로 바꾸면 symbols가 같아도 venueBooks 변경으로 다시 전송한다", () => {
    const r = rig();
    const stopKrx = r.wants.add("005930", WANT_PRIORITY.book, "krx");
    r.advance(WANT_DEBOUNCE_MS);
    expect(r.sent).toEqual([["005930"]]);
    expect(r.venueBooks).toEqual([[{ symbol: "005930", venue: "krx" }]]);

    stopKrx();
    const stopNxt = r.wants.add("005930", WANT_PRIORITY.book, "nxt");
    r.advance(WANT_DEBOUNCE_MS);
    expect(r.sent).toHaveLength(2);
    expect(r.venueBooks.at(-1)).toEqual([{ symbol: "005930", venue: "nxt" }]);

    stopNxt();
    r.wants.add("005930", WANT_PRIORITY.book);
    r.advance(WANT_DEBOUNCE_MS);
    expect(r.sent).toHaveLength(3);
    expect(r.venueBooks.at(-1)).toEqual([]);
  });

  test("같은 종목에 KRX와 NXT 호가를 동시에 열면 둘 다 전달하고 중복은 제거한다", () => {
    const r = rig();
    r.wants.add("005930", WANT_PRIORITY.book, "krx");
    r.wants.add("005930", WANT_PRIORITY.book, "nxt");
    r.wants.add("005930", WANT_PRIORITY.book, "krx");
    r.advance(WANT_DEBOUNCE_MS);
    expect(r.venueBooks.at(-1)).toEqual([
      { symbol: "005930", venue: "krx" },
      { symbol: "005930", venue: "nxt" },
    ]);
  });

  test("호가가 아닌 우선순위와 6자리 종목이 아닌 지수는 venueBooks에 넣지 않는다", () => {
    const r = rig();
    r.wants.add("005930", WANT_PRIORITY.trades, "krx");
    r.wants.add("000660", WANT_PRIORITY.bars, "nxt");
    r.wants.add("035420", WANT_PRIORITY.other, "krx");
    r.wants.add("051910", WANT_PRIORITY.watch, "nxt");
    r.wants.add("IDX:001", WANT_PRIORITY.book, "krx");
    r.advance(WANT_DEBOUNCE_MS);
    expect(r.venueBooks.at(-1)).toEqual([]);
  });
});
