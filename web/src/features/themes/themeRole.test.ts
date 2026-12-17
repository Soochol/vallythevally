import { expect, test } from "vitest";
import { isThemeLeader } from "./themeRole";

test("서버 leaders 목록에 든 종목에만 주도 표지를 붙인다", () => {
  const leaders = ["한화오션", "HD현대중공업"];
  expect(isThemeLeader({ symbol: "010140", name: "삼성중공업" }, leaders)).toBe(false);
  expect(isThemeLeader({ symbol: "042660", name: "한화오션" }, leaders)).toBe(true);
  expect(isThemeLeader({ symbol: "329180", name: "다른 이름" }, ["329180"])).toBe(true);
});

test("leaders가 비어 있으면 등락률 1위에도 대장주를 임의로 붙이지 않는다", () => {
  expect(isThemeLeader({ symbol: "005930", name: "삼성전자" }, [])).toBe(false);
});
