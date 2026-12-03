import { describe, expect, it } from "vitest";
import { exactSignedEok, formatEok, pointChangeOf, signedEok, signedPoints, signedRate } from "./marketFormat";

describe("marketFormat", () => {
  it("1만억 이상은 조로 묶는다", () => {
    expect(formatEok(12_345)).toBe("1.2조");
    expect(formatEok(9_876)).toBe("9,876억");
    expect(formatEok(-15_000)).toBe("−1.5조");
  });
  it("부호를 붙인다", () => {
    expect(signedEok(320)).toBe("+320억");
    expect(signedEok(-45)).toBe("−45억");
    expect(signedEok(0)).toBe("0억");
    expect(signedEok(12_480)).toBe("+1.2조");
    expect(signedEok(-15_600)).toBe("−1.6조");
    expect(signedRate(-0.67)).toBe("−0.67%");
    expect(signedRate(1.2)).toBe("+1.20%");
  });
  it("툴팁용 정확한 억 원 표기를 만든다", () => {
    expect(exactSignedEok(12_480)).toBe("+12,480억 원");
    expect(exactSignedEok(-8_787)).toBe("−8,787억 원");
    expect(exactSignedEok(-15_600)).toBe("−15,600억 원");
    expect(exactSignedEok(0)).toBe("0억 원");
  });
  it("등락률과 수준에서 포인트를 계산한다", () => {
    expect(pointChangeOf(2650, 1)).toBeCloseTo(26.2376, 3);
    expect(signedPoints(pointChangeOf(850.5, -0.3))).toBe("−2.56");
    expect(signedPoints(0)).toBe("0.00");
  });
});
