import { describe, expect, it } from "vitest";
import { entryOfView, MARKET_NAV, MARKET_SECTIONS, MARKET_VIEWS, sectionOf, viewOf } from "./marketSections";

describe("MARKET_SECTIONS", () => {
  it("구획 순서와 제목", () => {
    expect(MARKET_SECTIONS.map((section) => section.id)).toEqual(["top", "detail", "leaders", "turnoverCredit", "sectors", "breadth", "featured", "disclosures"]);
    expect(MARKET_SECTIONS.map((section) => section.title)).toEqual(["지수 · 누적 순매수", "기관 세부 순매수", "순매수 상위 종목", "거래대금 · 신용융자", "업종 · 테마", "등락 분포", "특징 종목", "주요 공시"]);
    expect(sectionOf("detail").group).toBe("flow");
    expect(sectionOf("sectors").title).toBe("업종 · 테마");
    expect(sectionOf("breadth").group).toBe("breadth");
  });

  it("위 줄 단추는 표의 entry에서 나오고 보기마다 하나다", () => {
    expect(MARKET_NAV.map((entry) => [entry.view, entry.label, entry.target])).toEqual([
      ["flow", "수급", "top"],
      ["rotation", "업종·테마", "sectors"],
      ["breadth", "등락·공시", "breadth"],
    ]);
    expect(MARKET_NAV.map((entry) => entry.view)).toEqual([...MARKET_VIEWS]);
  });

  it("?view 값은 flow·rotation·breadth만 구획을 가리킨다", () => {
    expect(viewOf("rotation")).toBe("rotation");
    expect(viewOf("pulse")).toBeNull();
    expect(viewOf("stocks")).toBeNull();
    expect(viewOf(null)).toBeNull();
    expect(entryOfView("rotation")).toBe("sectors");
  });
});
