import { describe, expect, it } from "vitest";
import { MARKET_SECTIONS, sectionOf } from "./marketSections";

describe("marketSections", () => {
  it("보기는 요약, 수급, 업종·테마, 등락·공시 순서다", () => {
    expect(MARKET_SECTIONS.map((section) => section.id)).toEqual(["pulse", "flow", "rotation", "breadth"]);
    expect(MARKET_SECTIONS.map((section) => section.title)).toEqual(["요약", "수급", "업종·테마", "등락·공시"]);
  });

  it("모르는 보기 값은 요약으로 읽는다", () => {
    expect(sectionOf("rotation")).toBe("rotation");
    expect(sectionOf("stocks")).toBe("pulse");
    expect(sectionOf(null)).toBe("pulse");
  });
});
