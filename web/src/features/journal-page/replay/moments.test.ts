import { describe, expect, test } from "vitest";
import type { JournalBar, JournalFill, JournalTrade } from "../journalTypes";
import { awaitsFirstTrade, barWindowOf, cutIndexAt, dayOfMoment, dayStartOf, growingBar, holdingAt, ladderFillsOfDay, momentOf, neighbourFill, openSecondOf, secondOfMoment, withinTrades } from "./moments";

const DAY = "2026-12-29";

const fill = (side: "buy" | "sell", seconds: number, price: number, qty: number): JournalFill => ({
  orderNo: `${side}${seconds}`,
  side,
  day: DAY,
  minutes: Math.floor(seconds / 60),
  seconds,
  timeLabel: "",
  price,
  qty,
}) as JournalFill;

const FIRST = fill("buy", 9 * 3600 + 7 * 60 + 12, 20_000, 100);
const SECOND = fill("buy", 9 * 3600 + 10 * 60, 21_000, 100);
const SOLD = fill("sell", 9 * 3600 + 20 * 60 + 5, 19_800, 150);
const FILLS = [FIRST, SECOND, SOLD];
const TRADE = { buys: [FIRST, SECOND], sells: [SOLD] } as unknown as JournalTrade;

const bar = (index: number): JournalBar => ({ t: dayStartOf(DAY) + 9 * 3600 + index * 180, day: DAY, minutes: 540 + index * 3, o: 100, h: 130, l: 80, c: 120, v: 50 });
const BARS = Array.from({ length: 40 }, (_, index) => bar(index));

const minute = (at: number, open: number, high: number, low: number, close: number) => ({ minute: at, open, high, low, close, volume: 10 }) as unknown as Parameters<typeof growingBar>[3][number];
const QUIET = { open: null, high: null, low: null, price: null, volume: 0 };

describe("복기 시각", () => {
  test("체결 시각은 한국 시각 날짜와 초로 되돌아온다", () => {
    expect(dayOfMoment(momentOf(FIRST))).toBe(DAY);
    expect(secondOfMoment(momentOf(FIRST))).toBe(FIRST.seconds);
    expect(dayOfMoment(dayStartOf(DAY))).toBe(DAY);
  });

  test("장 시작부터 열고, 장전에 산 날은 08시부터 연다", () => {
    expect(openSecondOf(FILLS, DAY)).toBe(9 * 3600);
    expect(openSecondOf([fill("buy", 8 * 3600 + 60, 1, 1), ...FILLS], DAY)).toBe(8 * 3600);
  });

  test("다음 체결로 갔다가 다시 누르면 그다음 체결로 간다", () => {
    const beforeFirst = momentOf(FIRST) - 3;
    expect(neighbourFill(FILLS, dayStartOf(DAY), 1)).toBe(FIRST);
    expect(neighbourFill(FILLS, beforeFirst, 1)).toBe(SECOND);
    expect(neighbourFill(FILLS, momentOf(SOLD) - 3, -1)).toBe(SECOND);
    expect(neighbourFill(FILLS, beforeFirst, -1)).toBeNull();
  });
});

describe("그 시각의 보유", () => {
  test("산 만큼 평단이 바뀌고 일부를 팔아도 평단은 그대로다", () => {
    expect(holdingAt(FILLS, momentOf(FIRST) - 1)).toBeNull();
    expect(holdingAt(FILLS, momentOf(FIRST))).toEqual({ quantity: 100, average: 20_000 });
    expect(holdingAt(FILLS, momentOf(SOLD))).toEqual({ quantity: 50, average: 20_500 });
  });

  test("호가에는 그날 체결만 초까지 넘긴다", () => {
    expect(ladderFillsOfDay(FILLS, "2026-12-28")).toEqual([]);
    expect(ladderFillsOfDay(FILLS, DAY)[0]).toEqual({ side: "buy", price: 20_000, quantity: 100, secondOfDay: FIRST.seconds });
  });
});

describe("그 시각의 봉", () => {
  test("시각이 든 봉을 고르고, 첫 봉 앞이면 없다", () => {
    expect(cutIndexAt(BARS, BARS[2]!.t + 179, "3")).toBe(2);
    expect(cutIndexAt(BARS, BARS[0]!.t - 1, "3")).toBe(-1);
    expect(cutIndexAt(BARS, BARS[0]!.t - 1, "D")).toBe(39);
  });

  test("자라는 봉은 지난 1분봉과 지금 만들어지는 봉만 합친다", () => {
    const minutes = [minute(540, 100, 105, 99, 104), minute(541, 104, 130, 80, 120), minute(542, 120, 125, 110, 111)];
    const at = dayStartOf(DAY) + 541 * 60 + 30;
    const forming = { minute: 541, open: 104, high: 108, low: 103, close: 107, volume: 4 };
    expect(growingBar(BARS[0]!, "3", at, minutes, forming, QUIET)).toMatchObject({ o: 100, h: 108, l: 99, c: 107, v: 14 });
  });

  test("통합 자료로 자라는 봉은 차트에 있는 거래소 봉의 범위와 거래량을 넘지 않는다", () => {
    const forming = { minute: 540, open: 101, high: 140, low: 70, close: 135, volume: 500 };
    expect(growingBar(BARS[0]!, "3", dayStartOf(DAY) + 540 * 60 + 5, [], forming, QUIET)).toMatchObject({ o: 100, h: 130, l: 80, c: 130, v: 50 });
  });

  test("체결이 아직 없는 봉은 비어 있다", () => {
    expect(growingBar(BARS[0]!, "3", dayStartOf(DAY) + 540 * 60, [], null, QUIET)).toBeNull();
    expect(growingBar(BARS[0]!, "D", dayStartOf(DAY) + 540 * 60, [], null, QUIET)).toBeNull();
  });

  test("봉으로 다시 볼 때는 산 날 첫 봉부터 마지막 체결 뒤 15봉까지다", () => {
    expect(barWindowOf([TRADE], BARS, "3")).toEqual({ from: 0, to: 21 });
    expect(barWindowOf([TRADE], [bar(0)], "D")).toBeNull();
  });

  test("여러 날 매매의 일봉은 산 날부터 마지막 체결 날까지다", () => {
    const days = ["2026-12-28", DAY, "2026-12-30", "2026-12-31"].map((day) => ({ ...bar(0), day, t: dayStartOf(day) }));
    const swing = { buys: [FIRST], sells: [{ ...SOLD, day: "2026-12-30" }] } as unknown as JournalTrade;
    expect(barWindowOf([swing], days, "D")).toEqual({ from: 1, to: 2 });
  });

  test("첫 체결을 기다리는 봉만 아직 없는 봉이고, 끝난 봉은 그대로 있다", () => {
    const open = dayStartOf(DAY) + 540 * 60;
    expect(awaitsFirstTrade(BARS[0]!, "3", open, null)).toBe(true);
    expect(awaitsFirstTrade(BARS[0]!, "3", open, BARS[0]!)).toBe(false);
    expect(awaitsFirstTrade(BARS[0]!, "3", open + 180, null)).toBe(false);
    expect(awaitsFirstTrade(BARS[0]!, "D", open - 86_400, null)).toBe(false);
  });

  test("산 날부터 판 날까지만 옮길 수 있고, 보유 중이면 뒤가 열려 있다", () => {
    expect(withinTrades(FILLS, false, DAY)).toBe(true);
    expect(withinTrades(FILLS, false, "2026-12-28")).toBe(false);
    expect(withinTrades(FILLS, false, "2026-12-30")).toBe(false);
    expect(withinTrades(FILLS, true, "2026-12-30")).toBe(true);
  });
});
