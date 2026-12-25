import { describe, expect, it } from "vitest";
import { orderablePrice, rateFromLast } from "./priceLink";

describe("orderablePrice", () => {
  it.each([
    [28_633, "28650"],
    [28_620, "28600"],
    [199_960, "200000"],
    [1_234.4, "1234"],
  ])("%s원을 호가 단위에 맞춘다", (raw, expected) => {
    expect(String(orderablePrice(raw, "common", false))).toBe(expected);
  });

  it("ETF는 5원 단위에 맞춘다", () => {
    expect(orderablePrice(28_633, "etf", false)).toBe(28_635);
  });

  it("지수는 소수 둘째 자리까지 둔다", () => {
    expect(orderablePrice(2_612.347, null, true)).toBe(2_612.35);
  });

  it("0 이하는 가격이 아니다", () => {
    expect(orderablePrice(0, "common", false)).toBeNull();
    expect(orderablePrice(-10, "common", false)).toBeNull();
  });
});

describe("rateFromLast", () => {
  it("현재가 대비 비율을 낸다", () => {
    expect(rateFromLast(110, 100)).toBeCloseTo(10);
    expect(rateFromLast(110, null)).toBeNull();
  });
});
