import { describe, expect, test } from "vitest";
import { direction, formatChange, formatDecimal, formatEokAmount, formatPercent, formatPrice, formatVolume, formatWonAmount } from "./format";

describe("formatPrice", () => {
  test.each([
    [85400, false, "85,400"],
    [193500, false, "193,500"],
    [1963.3, true, "1,963.30"],
    [5059.69, true, "5,059.69"],
    [0, false, "0"],
  ])("%d (지수 %s) → %s", (p, isIndex, want) => {
    expect(formatPrice(p, isIndex)).toBe(want);
  });
});

describe("formatChange", () => {
  test.each([
    [1600, false, "+1,600"],
    [-500, false, "−500"],
    [0, false, "0"],
    [68.64, true, "+68.64"],
    [-12.3, true, "−12.30"],
    [-0.001, true, "0.00"],
  ])("%d (지수 %s) → %s", (chg, isIndex, want) => {
    expect(formatChange(chg, isIndex)).toBe(want);
  });
});

describe("formatPercent", () => {
  test.each([
    [1.8617, "+1.86%"],
    [-0.5807, "−0.58%"],
    [0, "0.00%"],
    [-0.001, "0.00%"],
  ])("%d → %s", (pct, want) => {
    expect(formatPercent(pct)).toBe(want);
  });
});

describe("formatVolume", () => {
  test.each([
    [4594, "4,594"],
    [330_000, "33만"],
    [15_234_567, "1,523만"],
    [2_564_000_000, "25.64억"],
  ])("%d → %s", (v, want) => {
    expect(formatVolume(v)).toBe(want);
  });
});

test("direction", () => {
  expect([direction(3), direction(-1), direction(0)]).toEqual(["up", "down", "flat"]);
});

describe("formatWonAmount", () => {
  test.each([
    [1_130_670_300_000_000, "1,130.67조"],
    [1e12, "1.00조"],
    [234_500_000_000, "2,345억"],
    [100_000_000, "1억"],
    [9_500, "9,500원"],
  ])("%d → %s", (won, want) => {
    expect(formatWonAmount(won)).toBe(want);
  });
});

describe("formatDecimal", () => {
  test.each([
    [21.5, "21.50"],
    [-3.1, "−3.10"],
    [0, "0.00"],
    [-0.001, "0.00"],
    [1234.567, "1,234.57"],
  ])("%d → %s", (x, want) => {
    expect(formatDecimal(x)).toBe(want);
  });
});

describe("formatEokAmount", () => {
  test.each([
    [0, false, "0"],
    [5_000, false, "5,000원"],
    [99_990_000, false, "9,999만"],
    [99_996_000, false, "1.00억"],
    [100_000_000, false, "1.00억"],
    [9_999_000_000, false, "99.99억"],
    [10_000_000_000, false, "100억"],
    [123_400_000_000, false, "1,234억"],
    [1_000_000_000_000, false, "1.00조"],
    [12_340_000_000_000, false, "12.34조"],
    [120_000_000_000_000, false, "120조"],
    [-250_000_000, false, "−2.50억"],
    [-1_500_000_000_000, false, "−1.50조"],
    [0, true, "0"],
    [500_000_000, true, "+5.00억"],
    [123_400_000_000, true, "+1,234억"],
    [-99_990_000, true, "−9,999만"],
    [-1_000_000_000_000, true, "−1.00조"],
  ])("%d (signed=%s) → %s", (won, signed, want) => {
    expect(formatEokAmount(won, { signed })).toBe(want);
  });
});
