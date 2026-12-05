import { describe, expect, test } from "vitest";
import { direction, formatChange, formatDecimal, formatEokAmount, formatKrwCompact, formatMillionWonCompact, formatPercent, formatPrice, formatSignedMillionWonCompact, formatVolume } from "./format";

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
    [2_564_000_000, "25.6억"],
    [25_640_000_000, "256억"],
    [1_234_000_000_000, "1.2조"],
    [0, "0"],
    [9_999.4, "9,999"],
    [9_999.6, "1만"],
    [99_999_999, "1.0억"],
    [100_000_000, "1.0억"],
  ])("%d → %s", (v, want) => {
    expect(formatVolume(v)).toBe(want);
  });
});

describe("formatMillionWonCompact", () => {
  test.each([
    [0, "0"],
    [0.4, "0"],
    [42, "42백만"],
    [99.4, "99백만"],
    [99.6, "1.0억"],
    [100, "1.0억"],
    [12_345, "123억"],
    [-99.6, "1.0억"],
  ])("%d → %s", (millionWon, want) => {
    expect(formatMillionWonCompact(millionWon)).toBe(want);
  });

  test("부호 붙은 쪽도 같은 경계를 쓴다", () => {
    expect([formatSignedMillionWonCompact(0.4), formatSignedMillionWonCompact(99.6), formatSignedMillionWonCompact(-99.6)]).toEqual(["0", "+1.0억", "−1.0억"]);
  });
});

test("direction", () => {
  expect([direction(3), direction(-1), direction(0)]).toEqual(["up", "down", "flat"]);
});

describe("formatKrwCompact", () => {
  test.each([
    [0, "0", "0"],
    [0.004, "0", "0"],
    [1, "100만", "100만"],
    [80, "8,000만", "8,000만"],
    [99, "9,900만", "9,900만"],
    [99.995, "1.0억", "1.0억"],
    [100, "1.0억", "1.0억"],
    [149, "1.5억", "1.5억"],
    [540, "5.4억", "5.4억"],
    [996, "10.0억", "10.0억"],
    [1_200, "12.0억", "12.0억"],
    [8_000, "80.0억", "80.0억"],
    [9_950, "99.5억", "99.5억"],
    [80_000, "800억", "800억"],
    [123_400, "1,234억", "1,234억"],
    [999_940, "9,999억", "9,999억"],
    [999_960, "1조", "1.0조"],
    [1_234_000, "1조 2,340억", "1.2조"],
    [1_249_950, "1조 2,500억", "1.2조"],
    [12_499_950, "12조 5,000억", "12.5조"],
    [9_960_000, "9조 9,600억", "10.0조"],
    [12_000_000, "12조", "12.0조"],
    [1_130_670_000, "1,130조 6,700억", "1,131조"],
  ])("%d백만원 → full %s · short %s", (millionWon, full, short) => {
    expect(formatKrwCompact(millionWon, "full")).toBe(full);
    expect(formatKrwCompact(millionWon, "short")).toBe(short);
  });

  test("음수는 U+2212 부호를 붙인다", () => {
    expect(formatKrwCompact(-540, "short")).toBe("−5.4억");
    expect(formatKrwCompact(-1_234_000, "full")).toBe("−1조 2,340억");
    expect(formatKrwCompact(-0.001, "full")).toBe("0");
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
    [99_996_000, false, "1.0억"],
    [100_000_000, false, "1.0억"],
    [9_950_000_000, false, "99.5억"],
    [9_999_000_000, false, "100억"],
    [10_000_000_000, false, "100억"],
    [123_400_000_000, false, "1,234억"],
    [1_000_000_000_000, false, "1.0조"],
    [12_340_000_000_000, false, "12.3조"],
    [99_960_000_000_000, false, "100조"],
    [120_000_000_000_000, false, "120조"],
    [-250_000_000, false, "−2.5억"],
    [-1_500_000_000_000, false, "−1.5조"],
    [0, true, "0"],
    [500_000_000, true, "+5.0억"],
    [123_400_000_000, true, "+1,234억"],
    [-99_990_000, true, "−9,999만"],
    [-1_000_000_000_000, true, "−1.0조"],
  ])("%d (signed=%s) → %s", (won, signed, want) => {
    expect(formatEokAmount(won, { signed })).toBe(want);
  });
});
