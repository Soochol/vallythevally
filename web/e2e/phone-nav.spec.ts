import { RequestsFixture } from "./fixtures/requests";
import { indexCardWithoutBreadth } from "./fixtures/market-data";
import type { PublicSession } from "./fixtures/public-mode-data";
import { cell, chartOf, expect, test } from "./harness";
import { expectNoHorizontalScroll, openPhonePlace, openPhoneSearch, openPhoneSettings, PHONE, phoneTab, phoneView, openPhoneChartMore } from "./phone";

const PUBLIC_SESSION: PublicSession = { provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000 };

test.use(PHONE);

test("하단 다섯 칸과 이름 줄로 홈·관심·순위·수급·내 것·콘텐츠 페이지를 오가고 현재 자리와 다크 테마가 반영된다", async ({ page, scenario }) => {
  scenario.reply("/api/backtest/run", { body: { kind: "invalid", diagnostics: [] } });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "메뉴", exact: true })).toHaveCount(0);
  const header = page.getByTestId("phone-site-header");
  await expect(header).toBeVisible();
  await expect(page.locator("[data-phone-pane='home']")).toBeVisible();
  await expect(phoneTab(page, "시장")).toHaveAttribute("aria-current", "page");
  await expectNoHorizontalScroll(page);

  await openPhoneSearch(page);
  await expect(page.getByRole("dialog", { name: "종목 검색" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "종목 검색" })).toHaveCount(0);

  await openPhoneSettings(page);
  await expect(page).toHaveURL(/screen=me&section=settings/);
  await expect(page.locator("[data-phone-pane='me']")).toBeVisible();
  await expect(phoneTab(page, "내 것")).toHaveAttribute("aria-current", "page");

  const colors = page.locator("[data-phone-pane='me']").getByRole("group", { name: "색상" });
  const initialTheme = (await page.locator("html").getAttribute("data-theme")) ?? "dark";
  const toggled = initialTheme === "dark" ? { label: "화이트", theme: "light" } : { label: "다크", theme: "dark" };
  const restored = initialTheme === "dark" ? "다크" : "화이트";
  await colors.getByRole("button", { name: toggled.label, exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", toggled.theme);
  await colors.getByRole("button", { name: restored, exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", initialTheme);

  await openPhonePlace(page, "관심종목");
  await expect(page).toHaveURL(/screen=watch/);
  await expect(page.locator("[data-phone-pane='watch']")).toBeVisible();
  await expect(phoneTab(page, "관심")).toHaveAttribute("aria-current", "page");

  await openPhonePlace(page, "수급");
  await expect(page).toHaveURL(/\/market\?view=flow$/);
  await expect(page.locator("[data-phone-pane='flow']")).toBeVisible();
  await page.getByRole("radiogroup", { name: "수급 보기" }).getByRole("radio", { name: "고래", exact: true }).click();
  await expect(page).toHaveURL(/screen=flow&section=whale/);
  await expect(phoneView(page, "수급")).toHaveAttribute("aria-selected", "true");

  await openPhonePlace(page, "업종");
  await expect(page).toHaveURL(/\/market\?view=rotation$/);
  await expect(page.getByRole("main", { name: "시장", exact: true })).toBeVisible();

  await openPhonePlace(page, "히트맵");
  await expect(page).toHaveURL(/\/heatmap$/);
  await expect(page.getByRole("main", { name: "히트맵", exact: true })).toBeVisible();

  await openPhonePlace(page, "ETF");
  await expect(page).toHaveURL(/\/etf$/);
  await expect(page.getByRole("main", { name: "ETF", exact: true })).toBeVisible();

  await openPhonePlace(page, "매매 복기");
  await expect(page).toHaveURL(/\/journal$/);
  await expect(page.getByRole("main", { name: "매매 복기", exact: true })).toBeVisible();
  await expect(phoneTab(page, "내 것")).toHaveAttribute("aria-current", "page");

  await openPhonePlace(page, "백테스트");
  await expect(page).toHaveURL(/\/backtest$/);
  await expect(page.getByRole("main", { name: "백테스트", exact: true })).toBeVisible();

  await openPhonePlace(page, "순위");
  await expect(page).toHaveURL(/screen=rank/);
  await expect(page.locator("[data-phone-pane='rank']")).toBeVisible();
  await expect(phoneTab(page, "순위")).toHaveAttribute("aria-current", "page");

  await openPhonePlace(page, "오늘");
  await expect(page).toHaveURL(/\/(\?screen=home)?$/);
  await expect(page.locator("[data-phone-pane='home']")).toBeVisible();

  await page.locator("[data-home-card='ranking']").getByRole("button", { name: "모두 보기 ›" }).click();
  await expect(page).toHaveURL(/screen=rank/);
  await expect(page.locator("[data-phone-pane='rank']")).toBeVisible();
});

test("관심종목·조건검색이 열린 채 다른 화면으로 가면 숨겨지고 종목 화면으로 돌아오면 차트가 보인다", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("[data-phone-pane='home']")).toBeVisible();

  await openPhonePlace(page, "관심종목");
  await expect(page.locator("section[aria-label='관심종목']")).toBeVisible();

  await openPhonePlace(page, "오늘");
  await expect(page.locator("section[aria-label='관심종목']")).toBeHidden();

  await openPhonePlace(page, "조건검색");
  await expect(page.locator("aside[aria-label='조건검색']")).toBeVisible();
  await openPhoneSettings(page);
  await expect(page.locator("aside[aria-label='조건검색']")).toHaveCount(0);

  await page.goto("/?screen=stock");
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
});

test("로그아웃 시장에는 사이트 머리와 하단 다섯 칸이 없다", async ({ page, scenario }) => {
  scenario.publicMode.enable(null);
  await page.goto("/market");
  await expect(page.getByTestId("logged-in-home")).toBeVisible();
  await expect(page.getByTestId("phone-site-header")).toHaveCount(0);
  await expect(page.getByTestId("phone-tab-bar")).toHaveCount(0);
  await expect(page.getByTestId("phone-view-row")).toHaveCount(0);

  scenario.publicMode.enable(PUBLIC_SESSION);
  await page.goto("/");
  await expect(page.getByTestId("phone-site-header")).toBeVisible();
  await expect(page.getByTestId("phone-tab-bar")).toBeVisible();
});

test("공개 모드에서도 계정 · 설정에 계정 카드와 설정이 있고 종목 차트의 더 보기에 차트 이미지 내려받기가 있다", async ({ page, scenario }) => {
  scenario.publicMode.enable(PUBLIC_SESSION);
  new RequestsFixture(scenario);
  await page.goto("/market");
  await expect(page.getByRole("main", { name: "시장", exact: true })).toBeVisible();
  await openPhoneSettings(page);
  const mePane = page.locator("[data-phone-pane='me']");
  await expect(mePane).toBeVisible();
  await expect(mePane.getByRole("region", { name: "계정" })).toBeVisible();
  await expect(mePane.getByTestId("phone-me-account-settings-row")).toBeVisible();
  await expect(mePane.getByRole("group", { name: "색상" })).toBeVisible();
  await expect(mePane.getByRole("group", { name: "목록 줄 높이" })).toBeVisible();
  await expect(mePane.getByRole("button", { name: "화면 설정", exact: true })).toHaveCount(0);

  await page.goto("/?screen=stock");
  await expect((await openPhoneChartMore(page)).getByRole("menuitem", { name: "차트 이미지 내려받기", exact: true })).toBeVisible();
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

test("시장은 이름 줄 여섯 보기를 오가며 하단에는 시장 칸 하나만 켜지고 뒤로 가기는 보던 칸으로 간다", async ({ page }) => {
  await page.goto("/?screen=watch");
  await openPhonePlace(page, "오늘");
  const views = page.getByTestId("phone-view-row");
  await expect(views.getByRole("tab")).toHaveText(["오늘", "시황", "캘린더", "히트맵", "수급", "업종", "등락", "ETF"]);
  await expect(phoneView(page, "오늘")).toHaveAttribute("aria-selected", "true");

  await phoneView(page, "등락").click();
  await expect(page).toHaveURL(/\/market\?view=breadth$/);
  await expect(page.getByTestId("phone-breadth-distribution")).toBeVisible();
  await expect(phoneView(page, "등락")).toHaveAttribute("aria-selected", "true");

  await phoneView(page, "오늘").click();
  await expect(page).toHaveURL(/screen=home/);
  await expect(page.locator("[data-phone-pane='home']")).toBeVisible();
  await expect(phoneView(page, "오늘")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("phone-tab-bar").locator("[aria-current='page']")).toHaveText(["시장"]);

  await page.goBack();
  await expect(page).toHaveURL(/screen=watch/);
});
