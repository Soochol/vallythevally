import { describe, expect, it } from "vitest";
import { entryOfView, MARKET_NAV, MARKET_SECTIONS, MARKET_VIEWS, sectionOf, viewOf } from "./marketSections";

describe("MARKET_SECTIONS", () => {
  it("구획 순서와 제목", () => {
    expect(MARKET_SECTIONS.map((section) => section.id)).toEqual(["river", "top", "leaders", "sectors", "breadth", "turnoverCredit", "disclosures"]);
    expect(MARKET_SECTIONS.map((section) => section.title)).toEqual(["돈의 흐름", "시간별 지수와 누적 순매수", "주체와 종목", "업종과 테마", "등락 분포와 특징 종목", "거래대금과 신용융자", "주요 공시"]);
    expect(sectionOf("top").group).toBe("time");
    expect(sectionOf("sectors").title).toBe("업종과 테마");
    expect(sectionOf("breadth").group).toBe("breadth");
  });

  it("위 줄 단추는 표의 entry에서 나오고 보기마다 하나다", () => {
    expect(MARKET_NAV.map((entry) => [entry.view, entry.label, entry.target])).toEqual([
      ["flow", "돈의 흐름", "river"],
      ["time", "시간별", "top"],
      ["investors", "주체와 종목", "leaders"],
      ["rotation", "업종과 테마", "sectors"],
      ["breadth", "등락", "breadth"],
      ["money", "거래대금과 신용", "turnoverCredit"],
      ["disclosures", "공시", "disclosures"],
    ]);
    expect(MARKET_NAV.map((entry) => entry.view)).toEqual([...MARKET_VIEWS]);
  });

  it("?view 값은 정해진 보기만 구획을 가리킨다", () => {
    expect(viewOf("rotation")).toBe("rotation");
    expect(viewOf("pulse")).toBeNull();
    expect(viewOf("stocks")).toBeNull();
    expect(viewOf(null)).toBeNull();
    expect(entryOfView("rotation")).toBe("sectors");
  });
});
