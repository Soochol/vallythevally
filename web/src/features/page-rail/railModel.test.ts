import { expect, test } from "vitest";
import { ALL_PAGES } from "./pages";
import { RAIL_NAV_PAGES, railNavPagesFor, siteNavPagesFor } from "./railModel";

test("옆 막대 페이지 목록은 정해진 순서와 이름표를 가지며 시장을 맨 위에 두고 시장 종합을 제외한다", () => {
  expect(RAIL_NAV_PAGES).toEqual([
    { id: "home", path: "/", label: "시장" },
    { id: "workspace", path: "/chart", label: "차트" },
    { id: "heatmap", path: "/heatmap", label: "히트맵" },
    { id: "etf", path: "/etf", label: "ETF" },
    { id: "journal", path: "/journal", label: "매매 복기" },
    { id: "backtest", path: "/backtest", label: "백테스트" },
    { id: "board", path: "/board", label: "게시판" },
    { id: "requests", path: "/requests", label: "요청사항" },
    { id: "ops", path: "/ops", label: "운영" },
  ]);
  expect(RAIL_NAV_PAGES.map((page) => page.id).sort()).toEqual(
    ALL_PAGES.map((page) => page.id).filter((id) => id !== "market").sort(),
  );
});

test("운영은 공개 모드 운영자에게, 요청사항은 로그인한 사용자에게만 붙인다", () => {
  const base = ["home", "workspace", "heatmap", "etf", "journal", "backtest", "board"];
  expect(railNavPagesFor(false).map((page) => page.id)).toEqual(base);
  expect(railNavPagesFor(false, { operator: true, signedIn: true }).map((page) => page.id)).toEqual(base);
  expect(railNavPagesFor(true, { signedIn: true }).map((page) => page.id)).toEqual([...base, "requests"]);
  expect(railNavPagesFor(true, { operator: true, signedIn: true }).map((page) => page.id)).toEqual([...base, "requests", "ops"]);
});

test("상단 메뉴는 게시판과 요청사항을 커뮤니티 메뉴에 맡긴다", () => {
  expect(siteNavPagesFor(true).map((page) => page.id)).toEqual(["home", "workspace", "heatmap", "etf", "journal", "backtest"]);
});
