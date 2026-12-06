import { expect, test } from "vitest";
import { ALL_PAGES, isPageShown, pageOfPath, pathOfPage, PHONE_MORE_PAGES, phoneMorePagesFor, railPagesFor, RAIL_PAGES, SHORTCUT_PAGES, shortcutPagesFor } from "./pages";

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

test("모으기 페이지는 앱 모드의 레일·바로가기·폰 더보기에 있다", () => {
  expect(railPagesFor(false)).toEqual(RAIL_PAGES);
  expect(shortcutPagesFor(false)).toEqual(SHORTCUT_PAGES);
  expect(phoneMorePagesFor(false)).toEqual(PHONE_MORE_PAGES);
  expect(railPagesFor(false).some((page) => page.id === "accumulate")).toBe(true);
  expect(shortcutPagesFor(false).some((page) => page.id === "accumulate")).toBe(true);
  expect(phoneMorePagesFor(false).some((page) => page.id === "accumulate")).toBe(true);
  expect(isPageShown("accumulate", false)).toBe(true);
});

test("모으기 페이지는 공개 모드의 레일·바로가기·폰 더보기에서 빠지고 나머지는 그대로다", () => {
  expect(railPagesFor(true).map((page) => page.id)).toEqual(RAIL_PAGES.map((page) => page.id).filter((id) => id !== "accumulate"));
  expect(shortcutPagesFor(true).map((page) => page.id)).toEqual(SHORTCUT_PAGES.map((page) => page.id).filter((id) => id !== "accumulate"));
  expect(phoneMorePagesFor(true).map((page) => page.id)).toEqual(PHONE_MORE_PAGES.map((page) => page.id).filter((id) => id !== "accumulate"));
  expect(phoneMorePagesFor(true).map((page) => page.id)).toEqual(["heatmap", "etf", "journal", "backtest"]);
  expect(isPageShown("accumulate", true)).toBe(false);
  for (const page of ALL_PAGES.filter((entry) => entry.id !== "accumulate")) expect(isPageShown(page.id, true)).toBe(true);
});
