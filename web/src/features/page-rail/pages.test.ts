import { expect, test } from "vitest";
import { ALL_PAGES, isCardlessPage, isContentPage, isPageShown, labelOfPage, pageOfPath, pathOfPage, railPagesFor, RAIL_PAGES, stockPagePath, usesPageBackground } from "./pages";

test("주소가 페이지로 풀리고 끝의 빗금과 query는 무시한다", () => {
  expect(pageOfPath("/chart")).toBe("workspace");
  expect(pageOfPath("/")).toBe("home");
  expect(pageOfPath("/market")).toBe("market");
  expect(pageOfPath("/brief")).toBe("brief");
  expect(pageOfPath("/calendar")).toBe("calendar");
  expect(pageOfPath("/heatmap/")).toBe("heatmap");
  expect(pageOfPath("/etf")).toBe("etf");
  expect(pageOfPath("/board")).toBe("board");
  expect(pageOfPath("/board/")).toBe("board");
  expect(pageOfPath("/board/post-123")).toBe("board");
  expect(pageOfPath("/requests")).toBe("requests");
  expect(pageOfPath("/requests/")).toBe("requests");
  expect(pageOfPath("/requests/req-1")).toBe("requests");
  expect(pageOfPath("/journal")).toBe("journal");
  expect(pageOfPath("/journal/analytics")).toBe("journal");
  expect(pageOfPath("/journal/rules")).toBe("journal");
  expect(pageOfPath("/ops")).toBe("ops");
  expect(pageOfPath("/ops/")).toBe("ops");
  expect(pageOfPath(stockPagePath("005930"))).toBe("stock");
  expect(pageOfPath("/stock/005930/")).toBe("stock");
  expect(isContentPage("stock")).toBe(true);
  expect(isContentPage("brief")).toBe(true);
  expect(isContentPage("board")).toBe(true);
  expect(isContentPage("requests")).toBe(true);
  expect(isContentPage("ops")).toBe(true);
});

test("모르는 주소와 시세 수신 현황 주소는 페이지가 아니다", () => {
  expect(pageOfPath("/collector")).toBeNull();
  expect(pageOfPath("/replay")).toBeNull();
  expect(pageOfPath("/market/x")).toBeNull();
  expect(pageOfPath("/nope")).toBeNull();
  expect(pageOfPath("/stock")).toBeNull();
  expect(pageOfPath("/stock/005930/x")).toBeNull();
  expect(pageOfPath("/accumulate")).toBeNull();
});

test("카드 없는 모양은 차트 작업 화면과 홈을 뺀 모든 페이지에 켠다", () => {
  expect(new Set(ALL_PAGES.map((page) => page.id).filter(isCardlessPage))).toEqual(new Set(["home", "market", "brief", "calendar", "heatmap", "etf", "board", "requests", "journal", "backtest", "ops", "stock"]));
});

test("페이지 바탕은 차트 작업 화면과 카드 없는 페이지가 함께 쓴다", () => {
  const ids = ALL_PAGES.map((page) => page.id);
  expect(usesPageBackground("workspace")).toBe(true);
  expect(ids.filter((id) => isCardlessPage(id) && !usesPageBackground(id))).toEqual([]);
  expect([usesPageBackground("home"), usesPageBackground("ops")]).toEqual([true, true]);
});

test("모든 페이지는 자기 주소와 이름을 돌려준다", () => {
  for (const page of ALL_PAGES) {
    expect(pageOfPath(pathOfPage(page.id))).toBe(page.id);
    expect(labelOfPage(page.id)).toBe(page.label);
  }
});

test("로컬 모드에서는 운영과 요청사항 페이지를 숨긴다", () => {
  const withoutRestricted = RAIL_PAGES.map((page) => page.id).filter((id) => id !== "ops" && id !== "requests");
  expect(railPagesFor(false).map((page) => page.id)).toEqual(withoutRestricted);
  expect(railPagesFor(false, { operator: true, signedIn: true }).map((page) => page.id)).toEqual(withoutRestricted);
  expect(isPageShown("ops", false, { operator: false })).toBe(false);
  expect(isPageShown("ops", false, { operator: true })).toBe(false);
  expect(isPageShown("requests", false, { signedIn: true })).toBe(false);
});

test("공개 모드 비로그인은 운영과 요청사항을 숨기고 로그인한 비운영자는 요청사항만 보인다", () => {
  const withoutOpsAndRequests = RAIL_PAGES.map((page) => page.id).filter((id) => id !== "ops" && id !== "requests");
  const withoutOps = RAIL_PAGES.map((page) => page.id).filter((id) => id !== "ops");
  expect(railPagesFor(true, { operator: false, signedIn: false }).map((page) => page.id)).toEqual(withoutOpsAndRequests);
  expect(railPagesFor(true, { operator: false, signedIn: true }).map((page) => page.id)).toEqual(withoutOps);
  expect(isPageShown("ops", true, { operator: false, signedIn: true })).toBe(false);
  expect(isPageShown("requests", true, { operator: false, signedIn: false })).toBe(false);
  expect(isPageShown("requests", true, { operator: false, signedIn: true })).toBe(true);
  for (const page of ALL_PAGES.filter((entry) => entry.id !== "ops" && entry.id !== "requests")) {
    expect(isPageShown(page.id, true, { operator: false, signedIn: false })).toBe(true);
  }
});

test("공개 모드 로그인한 운영자는 레일에 운영과 요청사항이 모두 보인다", () => {
  expect(railPagesFor(true, { operator: true, signedIn: true })).toEqual(RAIL_PAGES);
  expect(isPageShown("ops", true, { operator: true, signedIn: true })).toBe(true);
  expect(isPageShown("requests", true, { operator: true, signedIn: true })).toBe(true);
});
