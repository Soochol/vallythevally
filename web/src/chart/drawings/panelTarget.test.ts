import { describe, expect, test } from "vitest";
import { parseDrawingPanel } from "./panelTarget";

describe("parseDrawingPanel", () => {
  test("알려진 지표와 축 도메인은 타입이 좁혀진 DrawingPanelRef를 돌려준다", () => {
    expect(parseDrawingPanel({ indicator: "rsi", scale: "bound_0_100", indicatorId: "rsi-1" })).toEqual({
      indicator: "rsi",
      scale: "bound_0_100",
      indicatorId: "rsi-1",
    });

    expect(parseDrawingPanel({ indicator: "macd", scale: "oscillator_zero", indicatorId: null })).toEqual({
      indicator: "macd",
      scale: "oscillator_zero",
      indicatorId: null,
    });
  });

  test("알지 못하는 지표나 축 도메인은 가격 패널로 폴백하지 않고 unknown을 돌려준다", () => {
    expect(parseDrawingPanel({ indicator: "future_osc", scale: "bound_0_100", indicatorId: "f-1" })).toBe("unknown");
    expect(parseDrawingPanel({ indicator: "rsi", scale: "future_scale", indicatorId: "rsi-1" })).toBe("unknown");
    expect(parseDrawingPanel({ indicator: "future_osc", scale: "future_scale", indicatorId: null })).toBe("unknown");
    expect(parseDrawingPanel({ indicator: "toString", scale: "bound_0_100", indicatorId: null })).toBe("unknown");
    expect(parseDrawingPanel({ indicator: "constructor", scale: "bound_0_100", indicatorId: null })).toBe("unknown");
  });
});
