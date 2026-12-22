import { describe, expect, test } from "vitest";
import {
  clampRightOffset,
  effectiveRightOffset,
  ichimokuRightOffsetFloor,
  isRightOffset,
  resolveRightOffset,
  RIGHT_OFFSET_DEFAULT,
  RIGHT_OFFSET_MAX,
  RIGHT_OFFSET_MIN,
  RIGHT_OFFSET_PRESETS,
  showsWholeHistory,
} from "./rightOffset";
import type { IndicatorConfig } from "./settings";

const ichimoku = (
  displacement: number,
  options: { visible?: boolean; panel?: IndicatorConfig["panel"] } = {},
): IndicatorConfig => ({
  id: "ichi",
  panel: options.panel ?? "price",
  visible: options.visible ?? true,
  spec: { kind: "ichimoku", conversion: 9, base: 26, spanB: 52, displacement },
  style: { colors: ["ind-1"], width: 1 },
});

describe("rightOffset validation and clamping", () => {
  test("constants define the documented defaults and bounds", () => {
    expect(RIGHT_OFFSET_DEFAULT).toBe(6);
    expect(RIGHT_OFFSET_MIN).toBe(0);
    expect(RIGHT_OFFSET_MAX).toBe(100);
    expect(RIGHT_OFFSET_PRESETS).toEqual([0, 3, 6, 12, 24]);
  });

  test("isRightOffset accepts integers in [0, 100] and rejects everything else", () => {
    expect(isRightOffset(0)).toBe(true);
    expect(isRightOffset(6)).toBe(true);
    expect(isRightOffset(100)).toBe(true);
    expect(isRightOffset(-1)).toBe(false);
    expect(isRightOffset(101)).toBe(false);
    expect(isRightOffset(1.5)).toBe(false);
    expect(isRightOffset(Number.NaN)).toBe(false);
    expect(isRightOffset(Number.POSITIVE_INFINITY)).toBe(false);
    expect(isRightOffset(null)).toBe(false);
    expect(isRightOffset(undefined)).toBe(false);
    expect(isRightOffset("6")).toBe(false);
  });

  test("clampRightOffset rounds finite numbers into [0, 100] and rejects non-finite values", () => {
    expect(clampRightOffset(150)).toBe(100);
    expect(clampRightOffset(-1)).toBe(0);
    expect(clampRightOffset(12.6)).toBe(13);
    expect(clampRightOffset(0)).toBe(0);
    expect(clampRightOffset(6)).toBe(6);
    expect(clampRightOffset(Number.NaN)).toBeNull();
    expect(clampRightOffset(Number.POSITIVE_INFINITY)).toBeNull();
    expect(clampRightOffset(Number.NEGATIVE_INFINITY)).toBeNull();
  });
});

describe("ichimoku floor and resolution", () => {
  test("showsWholeHistory is true only for Q and Y with automatic visibleBars", () => {
    expect(showsWholeHistory("Q", null)).toBe(true);
    expect(showsWholeHistory("Y", null)).toBe(true);
    expect(showsWholeHistory("Q", 20)).toBe(false);
    expect(showsWholeHistory("Y", 10)).toBe(false);
    expect(showsWholeHistory("D", null)).toBe(false);
    expect(showsWholeHistory("5m", null)).toBe(false);
  });

  test("ichimokuRightOffsetFloor applies displacement + 4 capped at 32 for visible price ichimoku only", () => {
    expect(ichimokuRightOffsetFloor([])).toBe(0);
    expect(ichimokuRightOffsetFloor([ichimoku(26)])).toBe(30);
    expect(ichimokuRightOffsetFloor([ichimoku(40)])).toBe(32);
    expect(ichimokuRightOffsetFloor([ichimoku(26, { visible: false })])).toBe(0);
    expect(ichimokuRightOffsetFloor([ichimoku(26, { panel: "p1" })])).toBe(0);
    expect(ichimokuRightOffsetFloor([ichimoku(10), ichimoku(26)])).toBe(30);
  });

  test("effectiveRightOffset takes the larger of configured rightOffset and visible ichimoku floor", () => {
    expect(effectiveRightOffset({ rightOffset: 6, indicators: [] })).toBe(6);
    expect(effectiveRightOffset({ rightOffset: 0, indicators: [] })).toBe(0);
    expect(effectiveRightOffset({ rightOffset: 6, indicators: [ichimoku(26)] })).toBe(30);
    expect(effectiveRightOffset({ rightOffset: 40, indicators: [ichimoku(26)] })).toBe(40);
    expect(effectiveRightOffset({ rightOffset: 6, indicators: [ichimoku(40)] })).toBe(32);
    expect(effectiveRightOffset({ rightOffset: 6, indicators: [ichimoku(26, { visible: false })] })).toBe(6);
  });

  test("resolveRightOffset distinguishes wholeHistory, ichimoku override, and configured margin", () => {
    expect(resolveRightOffset("D", { visibleBars: null, rightOffset: 6, indicators: [] }))
      .toEqual({ kind: "configured", bars: 6 });
    expect(resolveRightOffset("D", { visibleBars: null, rightOffset: 0, indicators: [] }))
      .toEqual({ kind: "configured", bars: 0 });
    expect(resolveRightOffset("D", { visibleBars: null, rightOffset: 6, indicators: [ichimoku(26)] }))
      .toEqual({ kind: "ichimoku", configured: 6, bars: 30 });
    expect(resolveRightOffset("D", { visibleBars: null, rightOffset: 30, indicators: [ichimoku(26)] }))
      .toEqual({ kind: "configured", bars: 30 });
    expect(resolveRightOffset("D", { visibleBars: null, rightOffset: 40, indicators: [ichimoku(26)] }))
      .toEqual({ kind: "configured", bars: 40 });
    expect(resolveRightOffset("D", { visibleBars: null, rightOffset: 6, indicators: [ichimoku(40)] }))
      .toEqual({ kind: "ichimoku", configured: 6, bars: 32 });
    expect(resolveRightOffset("D", { visibleBars: null, rightOffset: 6, indicators: [ichimoku(26, { visible: false })] }))
      .toEqual({ kind: "configured", bars: 6 });

    expect(resolveRightOffset("Q", { visibleBars: null, rightOffset: 24, indicators: [ichimoku(26)] }))
      .toEqual({ kind: "wholeHistory" });
    expect(resolveRightOffset("Y", { visibleBars: null, rightOffset: 0, indicators: [] }))
      .toEqual({ kind: "wholeHistory" });
    expect(resolveRightOffset("Q", { visibleBars: 20, rightOffset: 24, indicators: [] }))
      .toEqual({ kind: "configured", bars: 24 });
    expect(resolveRightOffset("Y", { visibleBars: 10, rightOffset: 6, indicators: [ichimoku(26)] }))
      .toEqual({ kind: "ichimoku", configured: 6, bars: 30 });
  });
});
