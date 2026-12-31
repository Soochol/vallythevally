import { expect, test } from "vitest";
import { fundInScope, themeOfFund } from "./fundThemes";

test.each([
  ["KODEX 반도체레버리지", true, "레버리지"],
  ["TIGER 200선물인버스2X", false, "인버스"],
  ["TIGER 반도체TOP10", true, "반도체"],
  ["PLUS K방산", true, "조선과 방산"],
  ["TIGER 200 중공업", true, "그 밖의 국내 주식"],
  ["KODEX 200", true, "시장 지수"],
  ["KODEX CD금리액티브(합성)", false, "단기 자금"],
  ["TIGER 미국S&P500", false, "해외 주식"],
  ["모르는 이름", false, "그 밖의 자산"],
])("%s는 이름으로 %s 묶음에 든다", (name, domestic, theme) => {
  expect(themeOfFund(name, domestic)).toBe(theme);
});

test("업종과 테마에는 지수와 레버리지와 해외 ETF를 넣지 않는다", () => {
  const shown = (scope: "themes" | "domestic" | "all") => [["반도체", true], ["시장 지수", true], ["레버리지", true], ["해외 주식", false]].filter(([theme, domestic]) => fundInScope(theme as string, domestic as boolean, scope)).length;
  expect([shown("themes"), shown("domestic"), shown("all")]).toEqual([1, 3, 4]);
});
