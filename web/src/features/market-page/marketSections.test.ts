import { describe, expect, it } from "vitest";
import { entryOfView, MARKET_SECTIONS, MARKET_VIEWS, sectionOf, viewOf } from "./marketSections";

describe("MARKET_SECTIONS", () => {
  it("구획 순서", () => {
    expect(MARKET_SECTIONS.map((section) => section.id)).toEqual(["river", "top", "leaders", "breadth", "sectors", "themes", "ranking", "disclosures", "turnoverCredit", "funds", "community", "workspace", "calendar"]);
    expect(sectionOf("top").group).toBe("time");
    expect(sectionOf("sectors").title).toBe("업종과 테마");
    expect(sectionOf("breadth").group).toBe("breadth");
  });

  it("보기마다 그 묶음의 첫 구획이 시작 자리다", () => {
    expect(MARKET_VIEWS.map((view) => [view, entryOfView(view)])).toEqual([
      ["flow", "river"],
      ["time", "top"],
      ["investors", "leaders"],
      ["breadth", "breadth"],
      ["rotation", "sectors"],
      ["ranking", "ranking"],
      ["disclosures", "disclosures"],
      ["money", "turnoverCredit"],
      ["funds", "funds"],
    ]);
  });

  it("?view 값은 정해진 보기만 구획을 가리킨다", () => {
    expect(viewOf("rotation")).toBe("rotation");
    expect(viewOf("pulse")).toBeNull();
    expect(viewOf("stocks")).toBeNull();
    expect(viewOf(null)).toBeNull();
    expect(entryOfView("rotation")).toBe("sectors");
  });
});
