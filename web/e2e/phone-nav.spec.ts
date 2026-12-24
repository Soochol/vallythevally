import { indexCardWithoutBreadth } from "./fixtures/market-data";
import type { PublicSession } from "./fixtures/public-mode-data";
import { cell, chartOf, expect, test } from "./harness";
import { expectNoHorizontalScroll, openPhoneMenuItem, openPhoneMoreItem, openPhoneSearch, PHONE } from "./phone";

const PUBLIC_SESSION: PublicSession = { provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000 };

test.use(PHONE);

test("사이트 머리와 ☰ 메뉴로 홈·관심·순위·수급·내 것·콘텐츠 페이지를 오가고 현재 항목과 다크 테마가 반영된다", async ({ page, scenario }) => {
  scenario.reply("/api/backtest/run", { body: { kind: "invalid", diagnostics: [] } });
  await page.goto("/");
  await expect(page.getByRole("navigation", { name: "휴대폰 탭" })).toHaveCount(0);
  const header = page.getByTestId("phone-site-header");
  await expect(header).toBeVisible();
  await expect(page.locator("[data-phone-pane='home']")).toBeVisible();
  await expectNoHorizontalScroll(page);

  await openPhoneSearch(page);
  await expect(page.getByRole("dialog", { name: "종목 검색" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "종목 검색" })).toHaveCount(0);

  await openPhoneMenuItem(page, "계정 · 설정");
  await expect(page).toHaveURL(/screen=me/);
  await expect(page.locator("[data-phone-pane='me']")).toBeVisible();

  await header.getByTestId("phone-menu-button").click();
  const menuSheet = page.getByTestId("phone-menu-sheet");
  await expect(menuSheet.locator("[data-phone-menu-item='me']")).toHaveAttribute("aria-current", "page");
  const themeSwitch = menuSheet.getByRole("switch", { name: "다크 테마", exact: true });
  const initialTheme = await page.locator("html").getAttribute("data-theme");
  await themeSwitch.click();
  const toggledTheme = initialTheme === "dark" ? "light" : "dark";
  await expect(page.locator("html")).toHaveAttribute("data-theme", toggledTheme);
  await themeSwitch.click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", initialTheme ?? "dark");

  await menuSheet.getByRole("button", { name: "관심종목", exact: true }).click();
  await expect(page).toHaveURL(/screen=watch/);
  await expect(page.locator("[data-phone-pane='watch']")).toBeVisible();

  await header.getByTestId("phone-menu-button").click();
  await expect(menuSheet.locator("[data-phone-menu-item='watch']")).toHaveAttribute("aria-current", "page");
  await menuSheet.getByRole("button", { name: "시장 수급", exact: true }).click();
  await expect(page).toHaveURL(/screen=flow/);
  await expect(page.locator("[data-phone-pane='flow']")).toBeVisible();

  await header.getByTestId("phone-menu-button").click();
  await expect(menuSheet.locator("[data-phone-menu-item='flow']")).toHaveAttribute("aria-current", "page");
  await menuSheet.getByRole("button", { name: "시장", exact: true }).click();
  await page.getByRole("tab", { name: "업종 · 테마", exact: true }).click();
  await expect(page).toHaveURL(/\/market\?view=rotation$/);
  await expect(page.getByRole("main", { name: "시장", exact: true })).toBeVisible();

  await header.getByTestId("phone-menu-button").click();
  await expect(menuSheet.locator("[data-phone-menu-item='home']")).toHaveAttribute("aria-current", "page");
  await menuSheet.getByRole("button", { name: "히트맵", exact: true }).click();
  await expect(page).toHaveURL(/\/heatmap$/);
  await expect(page.getByRole("main", { name: "히트맵", exact: true })).toBeVisible();

  await openPhoneMenuItem(page, "ETF");
  await expect(page).toHaveURL(/\/etf$/);
  await expect(page.getByRole("main", { name: "ETF", exact: true })).toBeVisible();

  await openPhoneMenuItem(page, "매매 복기");
  await expect(page).toHaveURL(/\/journal$/);
  await expect(page.getByRole("main", { name: "매매 복기", exact: true })).toBeVisible();

  await openPhoneMenuItem(page, "백테스트");
  await expect(page).toHaveURL(/\/backtest$/);
  await expect(page.getByRole("main", { name: "백테스트", exact: true })).toBeVisible();

  await openPhoneMenuItem(page, "순위");
  await expect(page).toHaveURL(/screen=rank/);
  await expect(page.locator("[data-phone-pane='rank']")).toBeVisible();

  await header.getByTestId("phone-menu-button").click();
  await expect(menuSheet.locator("[data-phone-menu-item='rank']")).toHaveAttribute("aria-current", "page");
  await menuSheet.getByRole("button", { name: "시장", exact: true }).click();
  await expect(page).toHaveURL(/screen=home/);
  await expect(page.locator("[data-phone-pane='home']")).toBeVisible();

  await page.locator("[data-home-card='ranking']").getByRole("button", { name: "모두 보기 ›" }).click();
  await expect(page).toHaveURL(/screen=rank/);
  await expect(page.locator("[data-phone-pane='rank']")).toBeVisible();
});

test("관심종목·스크리너가 열린 채 다른 화면으로 가면 숨겨지고 종목 화면으로 돌아오면 차트가 보인다", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("[data-phone-pane='home']")).toBeVisible();

  await openPhoneMenuItem(page, "관심종목");
  await expect(page.locator("section[aria-label='관심종목']")).toBeVisible();

  await openPhoneMenuItem(page, "시장");
  await expect(page.locator("section[aria-label='관심종목']")).toBeHidden();

  await openPhoneMoreItem(page, "스크리너");
  await expect(page.locator("aside[aria-label='스크리너']")).toBeVisible();
  await openPhoneMenuItem(page, "계정 · 설정");
  await expect(page.locator("aside[aria-label='스크리너']")).toHaveCount(0);

  await page.goto("/?screen=stock");
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
});

test("랜딩과 로그아웃 화면에는 사이트 머리와 메뉴가 없다", async ({ page, scenario }) => {
  scenario.publicMode.enable(null);
  await page.goto("/market");
  await expect(page.getByTestId("landing")).toBeVisible();
  await expect(page.getByTestId("phone-site-header")).toHaveCount(0);
  await expect(page.getByTestId("phone-menu-sheet")).toHaveCount(0);

  scenario.publicMode.enable(PUBLIC_SESSION);
  await page.goto("/home");
  await expect(page.getByTestId("landing")).toBeVisible();
  await expect(page.getByTestId("phone-site-header")).toHaveCount(0);
  await expect(page.getByTestId("phone-menu-sheet")).toHaveCount(0);
});

test("공개 모드에서도 계정 · 설정에 계정 카드와 설정이 있고 종목 머리에 차트 이미지 내려받기가 있다", async ({ page, scenario }) => {
  scenario.publicMode.enable(PUBLIC_SESSION);
  await page.goto("/market");
  await expect(page.getByRole("main", { name: "시장", exact: true })).toBeVisible();
  await openPhoneMenuItem(page, "계정 · 설정");
  const mePane = page.locator("[data-phone-pane='me']");
  await expect(mePane).toBeVisible();
  await expect(mePane.getByRole("region", { name: "계정" })).toBeVisible();
  await expect(mePane.getByTestId("phone-me-account-settings-row")).toBeVisible();
  await expect(mePane.getByRole("group", { name: "색상" })).toBeVisible();
  await expect(mePane.getByRole("group", { name: "목록 줄 높이" })).toBeVisible();
  await expect(mePane.getByRole("button", { name: "화면 설정", exact: true })).toHaveCount(0);

  await page.goto("/?screen=stock");
  await expect(page.getByRole("button", { name: "차트 이미지 내려받기", exact: true })).toBeVisible();
});

test("페이지 자료가 늦게 도착해도 사이트 머리 위치가 밀리지 않는다", async ({ page, scenario }) => {
  const held = scenario.hold((url) => url.pathname === "/api/market-overview/index");
  await page.goto("/market");
  await held.received;
  const header = page.getByTestId("phone-site-header");
  await expect(header).toBeVisible();
  const before = await header.boundingBox();
  held.reply({ body: indexCardWithoutBreadth("kospi") });
  await expect(page.getByRole("main", { name: "시장", exact: true })).toContainText("2,650.12");
  const after = await header.boundingBox();
  expect(Math.round(after!.y)).toBe(Math.round(before!.y));
  expect(Math.round(after!.height)).toBe(Math.round(before!.height));
});

test("시장은 하단 메뉴 네 칸으로 오늘·수급·업종과 테마·등락과 공시를 오가고 메뉴에는 시장 하나만 있다", async ({ page }) => {
  await page.goto("/?screen=watch");
  await openPhoneMenuItem(page, "시장");
  const bar = page.getByRole("tablist", { name: "시장 하단 메뉴" });
  await expect(bar.getByRole("tab")).toHaveText(["오늘", "수급", "업종 · 테마", "등락 · 공시"]);
  await expect(bar.getByRole("tab", { name: "오늘" })).toHaveAttribute("aria-selected", "true");

  await bar.getByRole("tab", { name: "등락 · 공시" }).click();
  await expect(page).toHaveURL(/\/market\?view=breadth$/);
  await expect(page.getByTestId("phone-breadth-distribution")).toBeVisible();
  await expect(bar.getByRole("tab", { name: "등락 · 공시" })).toHaveAttribute("aria-selected", "true");

  await bar.getByRole("tab", { name: "오늘" }).click();
  await expect(page).toHaveURL(/screen=home/);
  await expect(page.locator("[data-phone-pane='home']")).toBeVisible();
  await expect(bar.getByRole("tab", { name: "오늘" })).toHaveAttribute("aria-selected", "true");

  await page.getByTestId("phone-menu-button").click();
  const menuSheet = page.getByTestId("phone-menu-sheet");
  await expect(menuSheet.locator("[data-phone-menu-item='home']")).toHaveAttribute("aria-current", "page");
  await expect(menuSheet.getByRole("button", { name: "시장 종합" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(menuSheet).toHaveCount(0);

  await page.goBack();
  await expect(page).toHaveURL(/screen=watch/);
});
