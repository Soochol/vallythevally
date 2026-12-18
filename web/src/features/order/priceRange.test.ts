import { describe, expect, it } from "vitest";
import { visibleRowRange } from "./priceRange";

describe("보이는 행 범위", () => {
  it("맨 위에서는 0부터 시작한다", () => {
    expect(visibleRowRange(0, 240, 400, 24, 5)).toEqual({ start: 0, end: 15 });
  });

  it("맨 아래에서는 행 수에서 끝난다", () => {
    expect(visibleRowRange(400 * 24 - 240, 240, 400, 24, 5)).toEqual({ start: 385, end: 400 });
  });

  it("가운데에서는 보이는 행 앞뒤로 여유를 둔다", () => {
    expect(visibleRowRange(2_400, 240, 400, 24, 5)).toEqual({ start: 95, end: 115 });
  });

  it("초촘촘 16px 행 높이에서도 보이는 행 범위를 계산한다", () => {
    expect(visibleRowRange(0, 160, 400, 16, 5)).toEqual({ start: 0, end: 15 });
    expect(visibleRowRange(1_600, 160, 400, 16, 5)).toEqual({ start: 95, end: 115 });
    expect(visibleRowRange(400 * 16 - 160, 160, 400, 16, 5)).toEqual({ start: 385, end: 400 });
  });
});
