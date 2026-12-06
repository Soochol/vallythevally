import { describe, expect, test } from "vitest";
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
});
