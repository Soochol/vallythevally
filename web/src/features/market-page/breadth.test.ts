import { describe, expect, it } from "vitest";
import { formatOptionalCount } from "./breadth";

describe("breadth", () => {
  it("없는 종목 수는 '-'로 쓰고 있는 수는 자릿점을 넣는다", () => {
    expect(formatOptionalCount(null)).toBe("-");
    expect(formatOptionalCount(0)).toBe("0");
    expect(formatOptionalCount(1_234)).toBe("1,234");
  });
});
