import { describe, expect, it } from "vitest";
import { priceTopMargin } from "./axisSizer";

describe("priceTopMargin", () => {
  it("시·고·저·종 줄 아래 끝에서 4px 밑을 위 여백으로 쓴다", () => {
    expect(priceTopMargin(36, 700)).toBeCloseTo(40 / 700, 10);
    expect(priceTopMargin(36, 420)).toBeCloseTo(40 / 420, 10);
  });

  it("낮은 pane에서는 pane 높이의 25%까지만 쓴다", () => {
    expect(priceTopMargin(120, 200)).toBe(0.25);
  });

  it("줄이 없거나 숨겨졌으면 기존 8%다", () => {
    expect(priceTopMargin(null, 700)).toBe(0.08);
  });

  it("pane 높이를 모르면 기존 8%다", () => {
    expect(priceTopMargin(36, 0)).toBe(0.08);
  });
});
