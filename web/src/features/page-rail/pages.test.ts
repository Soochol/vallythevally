import { expect, test } from "vitest";
import { ALL_PAGES, isContentPage, isPageShown, pageOfPath, pathOfPage, railPagesFor, RAIL_PAGES, SHORTCUT_PAGES, shortcutPagesFor } from "./pages";

test("주소가 페이지로 풀리고 끝의 빗금과 query는 무시한다", () => {
  expect(pageOfPath("/")).toBe("workspace");
  expect(pageOfPath("/home")).toBe("home");
  expect(pageOfPath("/market")).toBe("market");
  expect(pageOfPath("/heatmap/")).toBe("heatmap");
  expect(pageOfPath("/etf")).toBe("etf");
  expect(pageOfPath("/journal")).toBe("journal");
  expect(pageOfPath("/journal/analytics")).toBe("journal");
  expect(pageOfPath("/accumulate")).toBe("accumulate");
  expect(pageOfPath("/accumulate/")).toBe("accumulate");
  expect(pageOfPath("/ops")).toBe("ops");
  expect(pageOfPath("/ops/")).toBe("ops");
  expect(isContentPage("ops")).toBe(true);
});

test("모르는 주소와 수집기 주소는 페이지가 아니다", () => {
  expect(pageOfPath("/collector")).toBeNull();
  expect(pageOfPath("/replay")).toBeNull();
  expect(pageOfPath("/market/x")).toBeNull();
  expect(pageOfPath("/nope")).toBeNull();
});

test("모든 페이지는 자기 주소로 돌아온다", () => {
  for (const page of ALL_PAGES) expect(pageOfPath(pathOfPage(page.id))).toBe(page.id);
});

test("바로가기 목록은 작업 영역과 운영을 제외한다", () => {
  expect(SHORTCUT_PAGES.map((page) => page.id)).not.toContain("workspace");
  expect(SHORTCUT_PAGES.map((page) => page.id)).not.toContain("ops");
});

test("로컬 모드에서는 모으기와 운영 페이지를 모두 숨긴다", () => {
  expect(railPagesFor(false).map((page) => page.id)).toEqual(RAIL_PAGES.map((page) => page.id).filter((id) => id !== "accumulate" && id !== "ops"));
  expect(railPagesFor(false, { operator: true }).map((page) => page.id)).toEqual(RAIL_PAGES.map((page) => page.id).filter((id) => id !== "accumulate" && id !== "ops"));
  expect(shortcutPagesFor(false)).toEqual(SHORTCUT_PAGES.filter((page) => page.id !== "accumulate"));
  expect(isPageShown("accumulate", false)).toBe(false);
  expect(isPageShown("accumulate", false, { desktopApp: true })).toBe(true);
  expect(isPageShown("ops", false, { operator: false })).toBe(false);
  expect(isPageShown("ops", false, { operator: true })).toBe(false);
});

test("공개 모드 웹 브라우저 비운영자는 모으기와 운영을 모두 숨긴다", () => {
  expect(railPagesFor(true, { operator: false, desktopApp: false }).map((page) => page.id)).toEqual(
    RAIL_PAGES.map((page) => page.id).filter((id) => id !== "accumulate" && id !== "ops"),
  );
  expect(shortcutPagesFor(true, { desktopApp: false }).map((page) => page.id)).toEqual(
    SHORTCUT_PAGES.map((page) => page.id).filter((id) => id !== "accumulate"),
  );
  expect(isPageShown("accumulate", true, { operator: false, desktopApp: false })).toBe(false);
  expect(isPageShown("ops", true, { operator: false, desktopApp: false })).toBe(false);
  for (const page of ALL_PAGES.filter((entry) => entry.id !== "accumulate" && entry.id !== "ops")) {
    expect(isPageShown(page.id, true, { operator: false, desktopApp: false })).toBe(true);
  }
});

test("공개 모드 웹 브라우저 운영자는 레일에 운영이 보이고 모으기는 숨긴다", () => {
  expect(railPagesFor(true, { operator: true, desktopApp: false }).map((page) => page.id)).toEqual(
    RAIL_PAGES.map((page) => page.id).filter((id) => id !== "accumulate"),
  );
  expect(isPageShown("ops", true, { operator: true, desktopApp: false })).toBe(true);
  expect(isPageShown("accumulate", true, { operator: true, desktopApp: false })).toBe(false);
});

test("공개 모드 데스크톱 앱에서는 모으기가 열리고 운영 페이지는 운영자에게만 보인다", () => {
  expect(railPagesFor(true, { operator: false, desktopApp: true }).map((page) => page.id)).toEqual(
    RAIL_PAGES.map((page) => page.id).filter((id) => id !== "ops"),
  );
  expect(shortcutPagesFor(true, { desktopApp: true })).toEqual(SHORTCUT_PAGES);
  expect(isPageShown("accumulate", true, { operator: false, desktopApp: true })).toBe(true);
  expect(isPageShown("ops", true, { operator: false, desktopApp: true })).toBe(false);

  expect(railPagesFor(true, { operator: true, desktopApp: true })).toEqual(RAIL_PAGES);
  expect(isPageShown("ops", true, { operator: true, desktopApp: true })).toBe(true);
  expect(isPageShown("accumulate", true, { operator: true, desktopApp: true })).toBe(true);
});
