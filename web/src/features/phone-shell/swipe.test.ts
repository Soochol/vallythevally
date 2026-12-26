import { describe, expect, it } from "vitest";
import { settleSwipe, swipeOffset } from "./swipe";

describe("휴대폰 넘기기 판정", () => {
  it.each([
    [91, 0, true],
    [-91, 0, true],
    [90, 0, false],
    [40, 0.46, true],
    [-40, -0.46, true],
    [40, 0.45, false],
    [40, -0.9, false],
    [-40, 0.9, false],
  ])("%d px, %d px/ms를 끌면 넘김이 %s다", (dx, velocity, turns) => {
    expect(settleSwipe(dx, velocity)).toBe(turns);
  });

  it("이웃이 없는 가장자리에서는 덜 따라온다", () => {
    expect(swipeOffset(100, true)).toBe(100);
    expect(swipeOffset(100, false)).toBeCloseTo(28);
  });
});
