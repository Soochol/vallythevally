import { describe, expect, it } from "vitest";
import { MARKET_FALLBACK_TOOLTIP, MARKET_SECTIONS, marketBasisOf } from "./marketSections";

describe("marketSections", () => {
  it("구역 표는 5개이며 D1 순서와 제목·부제를 따른다", () => {
    expect(MARKET_SECTIONS).toHaveLength(5);
    expect(MARKET_SECTIONS.map((section) => section.id)).toEqual(["pulse", "breadth", "flow", "rotation", "stocks"]);
    expect(MARKET_SECTIONS.map((section) => section.title)).toEqual([
      "지수·진단",
      "폭·체력",
      "수급",
      "업종·테마",
      "종목·공시",
    ]);
  });

  it("marketBasisOf는 전체 범위에서 코스피 기준 대체 배지를, 단일 시장에서는 해당 시장 배지를 낸다", () => {
    expect(marketBasisOf("all")).toEqual({
      label: "코스피 기준",
      fallback: true,
      tooltip: MARKET_FALLBACK_TOOLTIP,
    });
    expect(marketBasisOf("kospi")).toEqual({ label: "코스피", fallback: false });
    expect(marketBasisOf("kosdaq")).toEqual({ label: "코스닥", fallback: false });
  });
});
