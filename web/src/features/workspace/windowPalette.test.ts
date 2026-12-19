import { describe, expect, test } from "vitest";
import { CREATABLE_WINDOW_KINDS } from "../../layout/kinds";
import { filterWindowKindGroups, LINK_ROLE_DISPLAY, matchesWindowKind } from "./windowPalette";

describe("windowPalette", () => {
  test("빈 검색어는 모든 창 종류를 4개 묶음으로 돌려준다", () => {
    const groups = filterWindowKindGroups("   ");
    expect(groups.map((group) => group.label)).toEqual(["차트·분석", "호가·체결", "수급", "종목 찾기"]);
    expect(groups.flatMap((group) => group.kinds)).toHaveLength(CREATABLE_WINDOW_KINDS.length);
  });

  test("이름·공백 무시·초성·영문 종류 ID로 창 종류를 찾는다", () => {
    expect(matchesWindowKind("chart", "차트")).toBe(true);
    expect(matchesWindowKind("chart", "ㅊㅌ")).toBe(true);
    expect(matchesWindowKind("order", "ㅎㄱㅈㅁ")).toBe(true);
    expect(matchesWindowKind("normal_order", "ㅇㅂㅈㅁ")).toBe(true);
    expect(matchesWindowKind("normal_order", "일반주문")).toBe(true);
    expect(matchesWindowKind("whale", "ㄱㄹㅊㄱ")).toBe(true);
    expect(matchesWindowKind("tape_matrix", "호가미니")).toBe(true);
    expect(matchesWindowKind("watchlist", "WATCH")).toBe(true);
    expect(matchesWindowKind("investors", "수급")).toBe(true);
    expect(matchesWindowKind("investors", "ㅅㄱ")).toBe(true);
    expect(matchesWindowKind("investors", "외국인")).toBe(true);
    expect(matchesWindowKind("investors", "ㅇㄱㅇ")).toBe(true);
    expect(matchesWindowKind("news", "뉴스")).toBe(true);
    expect(matchesWindowKind("news", "기사")).toBe(true);
    expect(matchesWindowKind("news", "공시")).toBe(true);
    expect(matchesWindowKind("news", "news")).toBe(true);
    expect(matchesWindowKind("chart", "ㅎㄱ")).toBe(false);
    expect(matchesWindowKind("chart", "수급")).toBe(false);
  });

  test("별칭 검색으로 일별 투자자 창을 찾는다", () => {
    expect(filterWindowKindGroups("수급")).toEqual([
      { family: "flow", label: "수급", kinds: ["investors"] },
    ]);
  });

  test("검색 결과에 맞는 묶음만 남기고 없으면 빈 배열을 돌려준다", () => {
    expect(filterWindowKindGroups("ㅎㄱ")).toEqual([
      { family: "tape", label: "호가·체결", kinds: ["book", "order", "tape_matrix", "premarket"] },
    ]);
    expect(filterWindowKindGroups("없는종류")).toEqual([]);
  });

  test("연동 역할별 표시 기호와 설명을 제공한다", () => {
    expect(LINK_ROLE_DISPLAY.follows.glyph).toBe("↙");
    expect(LINK_ROLE_DISPLAY.sends.glyph).toBe("↗");
  });
});
