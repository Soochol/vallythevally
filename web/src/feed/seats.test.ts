import { describe, expect, test } from "vitest";
import { SEATS_PER_KEY } from "../vault-client/directFeedCopy";
import { MAX_WANTED_SYMBOLS, SeatWants, WANT_DEBOUNCE_MS, WANT_PRIORITY } from "./seats";

function rig() {
  const sent: (readonly string[])[] = [];
  const timers: { at: number; run: () => void; live: boolean }[] = [];
  let now = 0;
  const wants = new SeatWants((symbols) => sent.push(symbols), {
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
  return { wants, sent, advance };
}

describe("원하는 종목 목록 멈춤", () => {
  test("멈추면 빈 목록을 보내고, 풀면 쌓인 목록을 다시 보낸다", () => {
    const r = rig();
    r.wants.add("005930", WANT_PRIORITY.book);
    r.advance(WANT_DEBOUNCE_MS);
    r.wants.suspend(true);
    r.wants.add("000660", WANT_PRIORITY.trades);
    r.advance(WANT_DEBOUNCE_MS);
    expect(r.sent).toEqual([["005930"], []]);
    r.wants.suspend(false);
    r.advance(WANT_DEBOUNCE_MS);
    expect(r.sent).toEqual([["005930"], [], ["005930", "000660"]]);
  });
});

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

  test("창 10개·관심 150개·조건검색 50개는 창→관심→조건검색 순으로 줄 세워 앞 198개가 직결 좌석을 차지하고 나머지 12개는 조건검색 끝 12개다", () => {
    const r = rig();
    const sym = (n: number) => String(n).padStart(6, "0");
    const windowSymbols = Array.from({ length: 10 }, (_, i) => sym(i));
    const watchSymbols = Array.from({ length: 150 }, (_, i) => sym(100 + i));
    const screenerSymbols = Array.from({ length: 50 }, (_, i) => sym(300 + i));

    for (const symbol of screenerSymbols) r.wants.add(symbol, WANT_PRIORITY.screener);
    for (const symbol of watchSymbols) r.wants.add(symbol, WANT_PRIORITY.watch);
    const windowPriorities = [WANT_PRIORITY.book, WANT_PRIORITY.trades, WANT_PRIORITY.bars, WANT_PRIORITY.other] as const;
    windowSymbols.forEach((symbol, index) => r.wants.add(symbol, windowPriorities[index % windowPriorities.length]!));

    const ordered = r.wants.list();
    expect(ordered).toHaveLength(210);
    expect(new Set(ordered.slice(0, 10))).toEqual(new Set(windowSymbols));
    expect(ordered.slice(10, 160)).toEqual(watchSymbols);
    expect(ordered.slice(160)).toEqual(screenerSymbols);

    const seated = ordered.slice(0, SEATS_PER_KEY);
    const overflow = ordered.slice(SEATS_PER_KEY);
    expect(seated).toHaveLength(198);
    expect(seated.slice(10, 160)).toEqual(watchSymbols);
    expect(seated.slice(160)).toEqual(screenerSymbols.slice(0, 38));
    expect(overflow).toEqual(screenerSymbols.slice(38));
  });

  test("같은 종목이 창·관심·조건검색에 겹치면 창 순위로 1좌석만 차지해 조건검색 종목 하나가 더 198좌석에 들어간다", () => {
    const r = rig();
    const sym = (n: number) => String(n).padStart(6, "0");
    const shared = sym(0);
    r.wants.add(shared, WANT_PRIORITY.book);
    r.wants.add(shared, WANT_PRIORITY.trades);
    r.wants.add(shared, WANT_PRIORITY.bars);
    r.wants.add(shared, WANT_PRIORITY.watch);
    r.wants.add(shared, WANT_PRIORITY.screener);
    for (let i = 1; i < 10; i++) r.wants.add(sym(i), WANT_PRIORITY.other);
    for (let i = 0; i < 149; i++) r.wants.add(sym(100 + i), WANT_PRIORITY.watch);
    for (let i = 0; i < 40; i++) r.wants.add(sym(300 + i), WANT_PRIORITY.screener);

    const ordered = r.wants.list();
    expect(ordered).toHaveLength(199);
    expect(ordered[0]).toBe(shared);
    expect(ordered.filter((symbol) => symbol === shared)).toHaveLength(1);
    const seated = ordered.slice(0, SEATS_PER_KEY);
    expect(seated).toContain(sym(338));
    expect(ordered.slice(SEATS_PER_KEY)).toEqual([sym(339)]);
  });

  test("keepHidden 종목은 hiddenList로 따로 모아 전달하고 전체 목록이 같아도 hiddenList가 바뀌면 다시 알린다", () => {
    const pairs: [readonly string[], readonly string[]][] = [];
    const timers: { at: number; run: () => void; live: boolean }[] = [];
    let now = 0;
    const wants = new SeatWants((symbols, hidden) => pairs.push([symbols, hidden]), {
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

    wants.add("005930", WANT_PRIORITY.book);
    wants.add("000660", WANT_PRIORITY.other, { keepHidden: true });
    advance(WANT_DEBOUNCE_MS);
    expect(pairs).toEqual([[["005930", "000660"], ["000660"]]]);

    wants.add("005930", WANT_PRIORITY.trades, { keepHidden: true });
    advance(WANT_DEBOUNCE_MS);
    expect(pairs).toEqual([
      [["005930", "000660"], ["000660"]],
      [["005930", "000660"], ["005930", "000660"]],
    ]);

    wants.suspend(true);
    advance(WANT_DEBOUNCE_MS);
    expect(pairs.at(-1)).toEqual([[], []]);
  });
});
