import { describe, expect, test } from "vitest";
import { WINDOW_KIND_LIST } from "../../layout/kinds";
import { groupWindowKinds, KIND_FAMILIES, WINDOW_FAMILIES } from "./kindFamilies";

describe("kindFamilies", () => {
  test("모든 창 종류가 정의된 4개 묶음 가운데 하나에 속한다", () => {
    const familyIds = new Set(WINDOW_FAMILIES.map((family) => family.id));
    expect(WINDOW_FAMILIES.map((family) => [family.id, family.label])).toEqual([
      ["chart", "차트·분석"],
      ["tape", "호가·체결"],
      ["flow", "수급"],
      ["find", "종목 찾기"],
    ]);
    for (const kind of WINDOW_KIND_LIST) {
      expect(familyIds.has(KIND_FAMILIES[kind])).toBe(true);
    }
    expect(Object.keys(KIND_FAMILIES)).toHaveLength(WINDOW_KIND_LIST.length);
  });

  test("groupWindowKinds는 19개 창 종류를 정해진 묶음과 순서로 빠짐없이 나눈다", () => {
    const groups = groupWindowKinds(WINDOW_KIND_LIST);
    expect(groups).toEqual([
      { family: "chart", label: "차트·분석", kinds: ["chart", "indicators", "similar", "index_intraday"] },
      { family: "tape", label: "호가·체결", kinds: ["book", "order", "trades", "whale", "tape_matrix", "premarket", "portfolio"] },
      { family: "flow", label: "수급", kinds: ["program", "brokers", "investors"] },
      { family: "find", label: "종목 찾기", kinds: ["watchlist", "screener", "scanner", "ranking", "themes"] },
    ]);
    const flattened = groups.flatMap((group) => group.kinds);
    expect(new Set(flattened).size).toBe(WINDOW_KIND_LIST.length);
  });

  test("groupWindowKinds는 비어 있는 묶음을 빼고 부분 목록의 순서를 유지한다", () => {
    expect(groupWindowKinds(["themes", "program", "chart", "watchlist"])).toEqual([
      { family: "chart", label: "차트·분석", kinds: ["chart"] },
      { family: "flow", label: "수급", kinds: ["program"] },
      { family: "find", label: "종목 찾기", kinds: ["watchlist", "themes"] },
    ]);
  });
});
