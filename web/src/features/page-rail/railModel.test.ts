import { expect, test } from "vitest";
import { ALL_PAGES } from "./pages";
import { RAIL_NAV_PAGES, railNavPagesFor } from "./railModel";

test("옆 막대 페이지 목록은 정해진 순서와 이름표를 가지며 홈을 맨 위에 두고 게시판과 요청사항만 제외한다", () => {
  expect(RAIL_NAV_PAGES).toEqual([
    { id: "home", path: "/home", label: "홈" },
    { id: "workspace", path: "/", label: "차트" },
    { id: "market", path: "/market", label: "시장 종합" },
    { id: "heatmap", path: "/heatmap", label: "히트맵" },
    { id: "etf", path: "/etf", label: "ETF" },
    { id: "journal", path: "/journal", label: "매매 복기" },
    { id: "backtest", path: "/backtest", label: "백테스트" },
    { id: "ops", path: "/ops", label: "운영" },
  ]);
  expect(RAIL_NAV_PAGES.map((page) => page.id)).not.toContain("board");
  expect(RAIL_NAV_PAGES.map((page) => page.id)).not.toContain("requests");
  expect(RAIL_NAV_PAGES.map((page) => page.id).sort()).toEqual(
    ALL_PAGES.map((page) => page.id).filter((id) => id !== "board" && id !== "requests").sort(),
  );
});

test("옆 막대 페이지 목록은 공개 모드 운영자에게만 운영을 백테스트 뒤에 붙인다", () => {
  const withoutOps = ["home", "workspace", "market", "heatmap", "etf", "journal", "backtest"];
  expect(railNavPagesFor(false).map((page) => page.id)).toEqual(withoutOps);
  expect(railNavPagesFor(false, { operator: true }).map((page) => page.id)).toEqual(withoutOps);
  expect(railNavPagesFor(true, { operator: false }).map((page) => page.id)).toEqual(withoutOps);
  expect(railNavPagesFor(true, { operator: true }).map((page) => page.id)).toEqual([...withoutOps, "ops"]);
});
