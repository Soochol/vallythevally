import { describe, expect, it } from "vitest";
import { MARKET_SECTIONS } from "./marketSections";

describe("marketSections", () => {
  it("구역은 요약, 수급, 업종·테마, 등락·공시 순서다", () => {
    expect(MARKET_SECTIONS.map((section) => section.id)).toEqual(["pulse", "flow", "rotation", "breadth"]);
    expect(MARKET_SECTIONS.map((section) => section.title)).toEqual(["요약", "수급", "업종·테마", "등락·공시"]);
  });
});
