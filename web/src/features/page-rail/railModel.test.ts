import { expect, test } from "vitest";
import { ALL_PAGES } from "./pages";
import { navPagesOf, railNavFor, type NavVisibility } from "./railModel";

const ids = (publicMode: boolean, visibility?: NavVisibility) => {
  const { work, community } = railNavFor(publicMode, visibility);
  return { work: work.map((group) => group.map((page) => page.id)), community: community.map((page) => page.id) };
};

test("페이지는 시장과 차트·시황과 캘린더와 히트맵과 ETF·매매·운영과 소통 묶음으로 나뉘고 시장 종합을 뺀 모든 페이지가 한 번씩 있다", () => {
  const operator = { operator: true, signedIn: true };
  expect(ids(true, operator)).toEqual({ work: [["home", "workspace"], ["brief", "calendar", "heatmap", "etf"], ["journal", "backtest"], ["ops"]], community: ["board", "requests"] });
  expect(navPagesOf(railNavFor(true, operator)).map((page) => page.id).sort()).toEqual(
    ALL_PAGES.map((page) => page.id).filter((id) => id !== "market" && id !== "stock").sort(),
  );
});

test("운영은 공개 모드 운영자에게, 요청사항은 로그인한 사용자에게만 붙인다", () => {
  const work = [["home", "workspace"], ["brief", "calendar", "heatmap", "etf"], ["journal", "backtest"]];
  expect(ids(false, { operator: true, signedIn: true })).toEqual({ work, community: ["board"] });
  expect(ids(true, { signedIn: true })).toEqual({ work, community: ["board", "requests"] });
});

test("로그인 전에는 들어갈 수 있는 페이지만 남는다", () => {
  expect(ids(true, { visitorAccess: "realtime" })).toEqual({ work: [["home", "workspace"], ["calendar"]], community: [] });
  expect(ids(true, { visitorAccess: "charts" })).toEqual({ work: [["home", "workspace"], ["calendar"]], community: [] });
  expect(ids(true, { visitorAccess: "closed" })).toEqual({ work: [["home"], ["calendar"]], community: [] });
});
