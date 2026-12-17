import { describe, expect, it } from "vitest";
import { MARKET_SECTIONS } from "./marketSections";

describe("marketSections", () => {
  it("구역 표는 5개이며 D1 순서와 제목·부제를 따른다", () => {
    expect(MARKET_SECTIONS).toHaveLength(5);
    expect(MARKET_SECTIONS.map((section) => section.id)).toEqual(["pulse", "flow", "breadth", "rotation", "stocks"]);
    expect(MARKET_SECTIONS.map((section) => section.title)).toEqual([
      "지수",
      "수급",
      "폭·체력",
      "업종·테마",
      "종목·공시",
    ]);
  });
});
