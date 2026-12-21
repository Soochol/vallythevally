import { expect, test } from "vitest";
import { ALL_PAGES } from "./pages";
import { PAGE_RAIL_PANELS, RAIL_NAV_PAGES, railNavPagesFor, railPagePanelsFor } from "./railModel";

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

test("페이지별 패널 레지스트리는 작업 영역에만 이 종목을 두고 나머지는 빈 배열이다", () => {
  expect(Object.keys(PAGE_RAIL_PANELS).sort()).toEqual(ALL_PAGES.map((page) => page.id).sort());
  expect(railPagePanelsFor("workspace")).toEqual([{ id: "symbol", label: "이 종목", commTab: "symbol" }]);
  for (const page of ALL_PAGES.filter((entry) => entry.id !== "workspace")) {
    expect(railPagePanelsFor(page.id)).toEqual([]);
  }
});
