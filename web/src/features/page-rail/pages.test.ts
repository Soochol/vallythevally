import { expect, test } from "vitest";
import { ALL_PAGES, chartRailPagesFor, isContentPage, isPageShown, pageOfPath, pathOfPage, railPagesFor, RAIL_PAGES, SHORTCUT_PAGES, shortcutPagesFor } from "./pages";

test("주소가 페이지로 풀리고 끝의 빗금과 query는 무시한다", () => {
  expect(pageOfPath("/")).toBe("workspace");
  expect(pageOfPath("/home")).toBe("home");
  expect(pageOfPath("/market")).toBe("market");
  expect(pageOfPath("/heatmap/")).toBe("heatmap");
  expect(pageOfPath("/etf")).toBe("etf");
  expect(pageOfPath("/board")).toBe("board");
  expect(pageOfPath("/board/")).toBe("board");
  expect(pageOfPath("/board/post-123")).toBe("board");
  expect(pageOfPath("/journal")).toBe("journal");
  expect(pageOfPath("/journal/analytics")).toBe("journal");
  expect(pageOfPath("/ops")).toBe("ops");
  expect(pageOfPath("/ops/")).toBe("ops");
  expect(isContentPage("board")).toBe(true);
  expect(isContentPage("ops")).toBe(true);
});

test("모르는 주소와 수집기 주소는 페이지가 아니다", () => {
  expect(pageOfPath("/collector")).toBeNull();
  expect(pageOfPath("/replay")).toBeNull();
  expect(pageOfPath("/market/x")).toBeNull();
  expect(pageOfPath("/nope")).toBeNull();
  expect(pageOfPath("/accumulate")).toBeNull();
});

test("모든 페이지는 자기 주소로 돌아온다", () => {
  for (const page of ALL_PAGES) expect(pageOfPath(pathOfPage(page.id))).toBe(page.id);
});

test("바로가기 목록은 작업 영역과 운영을 제외한다", () => {
  expect(SHORTCUT_PAGES.map((page) => page.id)).not.toContain("workspace");
  expect(SHORTCUT_PAGES.map((page) => page.id)).not.toContain("ops");
});

test("차트 옆 막대 목록은 작업 영역을 제외하고 권한에 따라 운영을 제어한다", () => {
  const withoutWorkspaceAndOps = RAIL_PAGES.map((page) => page.id).filter((id) => id !== "workspace" && id !== "ops");
  expect(chartRailPagesFor(false).map((page) => page.id)).toEqual(withoutWorkspaceAndOps);
  expect(chartRailPagesFor(true, { operator: false }).map((page) => page.id)).toEqual(withoutWorkspaceAndOps);
  expect(chartRailPagesFor(true, { operator: true }).map((page) => page.id)).toEqual([
    ...withoutWorkspaceAndOps,
    "ops",
  ]);
});

test("로컬 모드에서는 운영 페이지를 숨긴다", () => {
  const withoutOps = RAIL_PAGES.map((page) => page.id).filter((id) => id !== "ops");
  expect(railPagesFor(false).map((page) => page.id)).toEqual(withoutOps);
  expect(railPagesFor(false, { operator: true }).map((page) => page.id)).toEqual(withoutOps);
  expect(shortcutPagesFor(false)).toEqual(SHORTCUT_PAGES);
  expect(isPageShown("ops", false, { operator: false })).toBe(false);
  expect(isPageShown("ops", false, { operator: true })).toBe(false);
});

test("공개 모드 비운영자는 운영만 숨기고 나머지 페이지는 모두 보인다", () => {
  expect(railPagesFor(true, { operator: false }).map((page) => page.id)).toEqual(RAIL_PAGES.map((page) => page.id).filter((id) => id !== "ops"));
  expect(shortcutPagesFor(true)).toEqual(SHORTCUT_PAGES);
  expect(isPageShown("ops", true, { operator: false })).toBe(false);
  for (const page of ALL_PAGES.filter((entry) => entry.id !== "ops")) {
    expect(isPageShown(page.id, true, { operator: false })).toBe(true);
  }
});

test("공개 모드 운영자는 레일에 운영이 보인다", () => {
  expect(railPagesFor(true, { operator: true })).toEqual(RAIL_PAGES);
  expect(isPageShown("ops", true, { operator: true })).toBe(true);
});
