import { describe, expect, it } from "vitest";
import { panelTopMargin, priceBottomMargin, priceTopMargin } from "./axisSizer";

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

  it("최고·최저를 켜면 봉 값 줄 아래에 글자 한 줄을 더 비운다", () => {
    expect(priceTopMargin(36, 420, 26)).toBeCloseTo(66 / 420, 10);
    expect(priceTopMargin(120, 120, 26)).toBe(0.4);
  });

  it("봉 값 줄이 없으면 8%와 글자 한 줄 가운데 큰 쪽이다", () => {
    expect(priceTopMargin(null, 700, 26)).toBe(0.08);
    expect(priceTopMargin(null, 200, 26)).toBeCloseTo(26 / 200, 10);
  });
});

describe("priceBottomMargin", () => {
  it("8%와 글자 한 줄 가운데 큰 쪽이고 25%를 넘지 않는다", () => {
    expect(priceBottomMargin(700, 0)).toBe(0.08);
    expect(priceBottomMargin(700, 26)).toBe(0.08);
    expect(priceBottomMargin(200, 26)).toBeCloseTo(26 / 200, 10);
    expect(priceBottomMargin(60, 26)).toBe(0.25);
    expect(priceBottomMargin(0, 26)).toBe(0.08);
  });
});

describe("panelTopMargin", () => {
  it("맨 아래 범례 줄 끝에서 4px 밑을 위 여백으로 쓴다", () => {
    expect(panelTopMargin({ bottom: 22, paneHeight: 126 })).toBeCloseTo(26 / 126, 10);
    expect(panelTopMargin({ bottom: 42, paneHeight: 192 })).toBeCloseTo(46 / 192, 10);
  });

  it("낮은 패널에서는 패널 높이의 50%까지만 쓴다", () => {
    expect(panelTopMargin({ bottom: 22, paneHeight: 50 })).toBe(0.5);
  });
});
