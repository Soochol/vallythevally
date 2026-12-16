import { describe, expect, test } from "vitest";
import type { ReplayFill } from "../../journal/replayFills";
import { dotHitWidths, fillDots } from "./replayFillDots";

const sec = (hour: number, minute: number, second = 0) => hour * 3600 + minute * 60 + second;
const fill = (side: "buy" | "sell", quantity: number, secondOfDay: number, price = 190_200): ReplayFill => ({ side, quantity, price, secondOfDay });
const RANGE = { startSec: sec(9, 0), endSec: sec(15, 30) };

describe("시간 막대 체결 점", () => {
  test("체결 시각(초)마다 점 하나를 시간순으로 만들고 이름표는 시각·방향·수량·가격이다", () => {
    const dots = fillDots([fill("sell", 2, sec(9, 30, 1), 190_300), fill("buy", 5, sec(9, 12, 6))], RANGE, "fill");
    expect(dots.map((dot) => [dot.second, dot.sides, dot.label])).toEqual([
      [sec(9, 12, 6), "buy", "09:12:06 매수 5 · 190,200원"],
      [sec(9, 30, 1), "sell", "09:30:01 매도 2 · 190,300원"],
    ]);
  });

  test("한투는 이름표 끝에 주문 시각 기준을 붙이고 키움은 붙이지 않는다", () => {
    const fills = [fill("buy", 5, sec(9, 12, 6))];
    expect(fillDots(fills, RANGE, "order")[0]!.label).toBe("09:12:06 매수 5 · 190,200원 · 주문 시각 기준");
    expect(fillDots(fills, RANGE, "fill")[0]!.label).not.toContain("주문 시각 기준");
  });

  test("한 초에 매수와 매도가 섞이면 both로 표시하고 이름표에 둘 다 적는다", () => {
    const [dot] = fillDots([fill("buy", 5, sec(9, 12, 6)), fill("sell", 1, sec(9, 12, 6), 190_300), fill("buy", 3, sec(9, 12, 6))], RANGE, "fill");
    expect(dot!.sides).toBe("both");
    expect(dot!.label).toBe("09:12:06 매수 8 · 190,200원, 매도 1 · 190,300원");
  });

  test("range 밖의 체결은 점을 만들지 않는다", () => {
    const dots = fillDots([fill("buy", 1, sec(8, 59, 59)), fill("buy", 1, sec(9, 0)), fill("buy", 1, sec(15, 29, 59)), fill("buy", 1, sec(15, 30))], RANGE, "fill");
    expect(dots.map((dot) => dot.second)).toEqual([sec(9, 0), sec(15, 29, 59)]);
  });

  test("누르는 넓이는 최대치를 넘지 않고 촘촘하면 이웃과 겹치지 않게 줄어든다", () => {
    expect(dotHitWidths([10, 100, 200])).toEqual([14, 14, 14]);
    const positions = [10, 16, 18, 100];
    const widths = dotHitWidths(positions);
    expect(widths).toEqual([6, 2, 2, 14]);
    for (let i = 1; i < positions.length; i++) {
      expect(positions[i - 1]! + widths[i - 1]! / 2).toBeLessThanOrEqual(positions[i]! - widths[i]! / 2);
    }
    expect(dotHitWidths([5])).toEqual([14]);
  });
});
