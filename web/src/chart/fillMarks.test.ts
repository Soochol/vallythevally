import { describe, expect, test } from "vitest";
import type { Bar } from "../api/generated/Bar";
import type { ReplayFill } from "../journal/replayFills";
import { barSeconds, legibleLabels, placeFillMarks } from "./fillMarks";

const DAY_START = 1_795_000_000;
const sec = (hour: number, minute: number, second = 0) => hour * 3600 + minute * 60 + second;
const bar = (t: number): Bar => ({ t, o: 100, h: 110, l: 90, c: 105, v: 1 });
const fill = (side: "buy" | "sell", quantity: number, secondOfDay: number, price = 100): ReplayFill => ({ side, quantity, price, secondOfDay });
const minutes = (from: number, count: number, step = 1) => Array.from({ length: count }, (_, i) => bar(DAY_START + sec(9, from + i * step)));

describe("체결이 든 봉 찾기", () => {
  test("1분봉은 체결 시각이 든 분의 봉에 붙인다", () => {
    const marks = placeFillMarks(minutes(0, 5), "1m", { dayStartUnix: DAY_START, fills: [fill("buy", 5, sec(9, 2, 30))] });
    expect(marks).toEqual([{ index: 2, t: DAY_START + sec(9, 2), side: "buy", quantity: 5 }]);
  });

  test("5분봉은 5분 구간 안의 체결을 그 봉에 붙이고 구간 끝 초는 다음 봉이다", () => {
    const bars = minutes(0, 4, 5);
    const marks = placeFillMarks(bars, "5m", {
      dayStartUnix: DAY_START,
      fills: [fill("buy", 1, sec(9, 4, 59)), fill("sell", 2, sec(9, 5, 0)), fill("buy", 3, sec(9, 12))],
    });
    expect(marks.map((mark) => [mark.index, mark.side, mark.quantity])).toEqual([[0, "buy", 1], [1, "sell", 2], [2, "buy", 3]]);
  });

  test("봉이 없는 분과 봉 사이 빈 구간의 체결은 그리지 않는다", () => {
    const bars = [bar(DAY_START + sec(9, 0)), bar(DAY_START + sec(9, 3))];
    const marks = placeFillMarks(bars, "1m", {
      dayStartUnix: DAY_START,
      fills: [fill("buy", 1, sec(9, 1, 10)), fill("buy", 1, sec(9, 2, 59)), fill("sell", 1, sec(8, 59, 59)), fill("sell", 4, sec(9, 4, 1))],
    });
    expect(marks.map((mark) => mark.index)).toEqual([]);
  });

  test("마지막 봉 뒤의 체결은 그리지 않고 첫 봉 앞의 체결도 그리지 않는다", () => {
    const marks = placeFillMarks(minutes(0, 2), "1m", { dayStartUnix: DAY_START, fills: [fill("buy", 1, sec(8, 0)), fill("buy", 1, sec(9, 2)), fill("buy", 7, sec(9, 1, 59))] });
    expect(marks.map((mark) => [mark.index, mark.quantity])).toEqual([[1, 7]]);
  });

  test("같은 봉의 같은 방향은 수량을 더하고 반대 방향은 따로 둔다", () => {
    const marks = placeFillMarks(minutes(0, 3), "1m", {
      dayStartUnix: DAY_START,
      fills: [fill("buy", 5, sec(9, 1, 5)), fill("buy", 3, sec(9, 1, 40), 101), fill("sell", 2, sec(9, 1, 50)), fill("buy", 1, sec(9, 2))],
    });
    expect(marks.map((mark) => [mark.index, mark.side, mark.quantity])).toEqual([[1, "buy", 8], [1, "sell", 2], [2, "buy", 1]]);
  });

  test("일봉 이상이거나 체결이 없으면 그리지 않는다", () => {
    const set = { dayStartUnix: DAY_START, fills: [fill("buy", 1, sec(9, 0))] };
    expect(placeFillMarks(minutes(0, 3), "D", set)).toEqual([]);
    expect(placeFillMarks(minutes(0, 3), "1m", null)).toEqual([]);
    expect(placeFillMarks(minutes(0, 3), "1m", { dayStartUnix: DAY_START, fills: [] })).toEqual([]);
    expect(placeFillMarks([], "1m", set)).toEqual([]);
    expect(barSeconds("W")).toBeNull();
    expect(barSeconds("30m")).toBe(1800);
  });
});

describe("글자 겹침", () => {
  test("이웃과 겹치는 글자는 둘 다 가리고 떨어진 글자는 남긴다", () => {
    expect(legibleLabels([{ x: 0, width: 30 }, { x: 10, width: 30 }, { x: 100, width: 30 }])).toEqual([false, false, true]);
  });

  test("순서가 섞여 들어와도 x로 이웃을 정한다", () => {
    expect(legibleLabels([{ x: 100, width: 30 }, { x: 0, width: 30 }, { x: 50, width: 30 }])).toEqual([true, true, true]);
  });
});
