import { describe, expect, it } from "vitest";
import { entryOfView, MARKET_NAV, MARKET_SECTIONS, MARKET_VIEWS, marketNavFor, sectionOf, viewOf } from "./marketSections";

describe("MARKET_SECTIONS", () => {
  it("구획 순서", () => {
    expect(MARKET_SECTIONS.map((section) => section.id)).toEqual(["river", "top", "leaders", "breadth", "sectors", "themes", "ranking", "disclosures", "turnoverCredit", "funds", "community", "workspace"]);
    expect(sectionOf("top").group).toBe("time");
    expect(sectionOf("sectors").title).toBe("업종과 테마");
    expect(sectionOf("breadth").group).toBe("breadth");
  });

  it("위 줄 단추는 표의 entry에서 나오고 보기마다 하나다", () => {
    expect(MARKET_NAV.map((entry) => [entry.view, entry.label, entry.target])).toEqual([
      ["flow", "돈의 흐름", "river"],
      ["time", "시간별", "top"],
      ["investors", "주체와 종목", "leaders"],
      ["breadth", "등락", "breadth"],
      ["rotation", "업종과 테마", "sectors"],
      ["ranking", "순위", "ranking"],
      ["disclosures", "공시", "disclosures"],
      ["money", "거래대금과 신용", "turnoverCredit"],
      ["funds", "ETF·고래", "funds"],
    ]);
    expect(MARKET_NAV.map((entry) => entry.view)).toEqual([...MARKET_VIEWS]);
  });

  it("로그아웃이면 로그인해야 받는 구획의 단추를 뺀다", () => {
    expect(marketNavFor(false)).toEqual(MARKET_NAV);
    expect(marketNavFor(true).map((entry) => entry.view)).toEqual(["flow", "breadth", "rotation", "ranking", "funds"]);
  });

  it("?view 값은 정해진 보기만 구획을 가리킨다", () => {
    expect(viewOf("rotation")).toBe("rotation");
    expect(viewOf("pulse")).toBeNull();
    expect(viewOf("stocks")).toBeNull();
    expect(viewOf(null)).toBeNull();
    expect(entryOfView("rotation")).toBe("sectors");
  });
});
