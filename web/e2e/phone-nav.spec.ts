import type { AccountStatus } from "../src/api/generated/AccountStatus";
import { indexCardWithoutBreadth } from "./fixtures/market-data";
import type { PublicSession } from "./fixtures/public-mode-data";
import { cell, chartOf, expect, test } from "./harness";
import { expectNoHorizontalScroll, openPhoneMoreItem, PHONE } from "./phone";

const SIGNED_OUT: AccountStatus = { state: "signed_out" };
const SIGNED_IN: AccountStatus = {
  state: "signed_in",
  provider: "google",
  accountId: "0123456789abcdef0123",
  signedInAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000,
  sync: { state: "running", lastSuccessAt: null, pendingDocuments: 0, refusedDocuments: 0, lastError: null },
};
const PUBLIC_SESSION: PublicSession = { provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000 };

test.use(PHONE);

test("다섯 탭을 오가고 화면 파일이 없는 탭은 준비 중입니다를 보이며 뒤로 가기와 탐색 두 번 검색이 동작한다", async ({ page }) => {
  await page.goto("/");
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
  const tabs = page.getByRole("navigation", { name: "휴대폰 탭" });
  await expect(tabs.getByRole("button")).toHaveCount(5);

  await tabs.locator("[data-phone-tab='home']").click();
  await expect(page).toHaveURL(/tab=home/);
  await expect(tabs.locator("[data-phone-tab='home']")).toHaveAttribute("aria-current", "page");
  await expect(page.locator("[data-phone-pane='home']")).toContainText("준비 중입니다");
  await expect(page.locator("[data-phone-pane='home']").getByRole("button", { name: "종목 검색", exact: true })).toBeVisible();
  await expectNoHorizontalScroll(page);

  await tabs.locator("[data-phone-tab='alerts']").click();
  await expect(page).toHaveURL(/tab=alerts/);
  await expect(tabs.locator("[data-phone-tab='alerts']")).toHaveAttribute("aria-current", "page");
  await expect(page.locator("[data-phone-pane='alerts']")).toContainText("준비 중입니다");

  await page.goBack();
  await expect(page).toHaveURL(/tab=home/);
  await expect(tabs.locator("[data-phone-tab='home']")).toHaveAttribute("aria-current", "page");

  await tabs.locator("[data-phone-tab='explore']").click();
  await expect(page).toHaveURL(/tab=explore/);
  await expect(tabs.locator("[data-phone-tab='explore']")).toHaveAttribute("aria-current", "page");

  await tabs.locator("[data-phone-tab='explore']").click();
  await expect(page.getByRole("dialog", { name: "종목 검색" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "종목 검색" })).toHaveCount(0);

  await openPhoneMoreItem(page, "히트맵");
  await expect(page).toHaveURL(/\/heatmap$/);
  await expect(page.getByRole("main", { name: "히트맵", exact: true })).toBeVisible();
  await expect(tabs.locator("[data-phone-tab='explore']")).toHaveAttribute("aria-current", "page");

  await openPhoneMoreItem(page, "ETF");
  await expect(page).toHaveURL(/\/etf$/);
  await expect(page.getByRole("main", { name: "ETF", exact: true })).toBeVisible();
  await expect(tabs.locator("[data-phone-tab='explore']")).toHaveAttribute("aria-current", "page");

  await openPhoneMoreItem(page, "매매 복기");
  await expect(page).toHaveURL(/\/journal$/);
  await expect(page.getByRole("main", { name: "매매 복기", exact: true })).toBeVisible();
  await expect(tabs.locator("[data-phone-tab='me']")).toHaveAttribute("aria-current", "page");
});

test("관심종목·스크리너가 열린 채 다른 탭으로 가면 닫히고 종목 화면으로 돌아오면 차트가 보인다", async ({ page }) => {
  await page.goto("/");
  await expect(chartOf(cell(page))).toHaveAttribute("data-bar-count", /^[1-9]\d*$/);
  const tabs = page.getByRole("navigation", { name: "휴대폰 탭" });

  await tabs.locator("[data-phone-tab='watch']").click();
  await expect(page.locator("section[aria-label='관심종목']")).toBeVisible();
  await expect(tabs.locator("[data-phone-tab='watch']")).toHaveAttribute("aria-current", "page");

  await tabs.locator("[data-phone-tab='home']").click();
  await expect(page.locator("section[aria-label='관심종목']")).toHaveCount(0);

  await openPhoneMoreItem(page, "스크리너");
  await expect(page.locator("aside[aria-label='스크리너']")).toBeVisible();
  await tabs.locator("[data-phone-tab='me']").click();
  await expect(page.locator("aside[aria-label='스크리너']")).toHaveCount(0);

  await page.goto("/?screen=stock");
  await expect(cell(page)).toBeVisible();
});

test("랜딩과 로그아웃 화면에는 하단 탭 줄이 없다", async ({ page, scenario }) => {
  scenario.live.account = SIGNED_OUT;
  await page.goto("/market");
  await expect(page.getByTestId("landing")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "휴대폰 탭" })).toHaveCount(0);

  scenario.live.account = SIGNED_IN;
  await page.goto("/home");
  await expect(page.getByTestId("landing")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "휴대폰 탭" })).toHaveCount(0);
});

test("공개 모드에서도 내 것 탭에 계정 카드와 설정이 있고 종목 머리에 차트 이미지 내려받기가 있다", async ({ page, scenario }) => {
  scenario.publicMode.enable(PUBLIC_SESSION);
  await page.goto("/market");
  await expect(page.getByRole("main", { name: "시장 종합", exact: true })).toBeVisible();
  await page.getByRole("navigation", { name: "휴대폰 탭" }).locator("[data-phone-tab='me']").click();
  const mePane = page.locator("[data-phone-pane='me']");
  await expect(mePane).toBeVisible();
  await expect(mePane.getByRole("region", { name: "계정" })).toBeVisible();
  await expect(mePane.getByRole("button", { name: "계정 설정", exact: true })).toBeVisible();
  await expect(mePane.getByRole("button", { name: "일반 · 화면 설정", exact: true })).toBeVisible();

  await page.goto("/?screen=stock");
  await page.getByRole("button", { name: "종목 더 보기", exact: true }).click();
  await expect(page.getByRole("menu", { name: "종목 더 보기", exact: true }).getByRole("menuitem", { name: "차트 이미지 내려받기", exact: true })).toBeVisible();
});

test("페이지 자료가 늦게 도착해도 하단 탭 줄 위치가 밀리지 않는다", async ({ page, scenario }) => {
  const held = scenario.hold((url) => url.pathname === "/api/market-overview/index");
  await page.goto("/market");
  await held.received;
  const tabs = page.getByRole("navigation", { name: "휴대폰 탭" });
  await expect(tabs).toBeVisible();
  const before = await tabs.boundingBox();
  held.reply({ body: indexCardWithoutBreadth("kospi") });
  await expect(page.getByRole("main", { name: "시장 종합", exact: true })).toContainText("2,650.12");
  const after = await tabs.boundingBox();
  expect(Math.round(after!.y)).toBe(Math.round(before!.y));
  expect(Math.round(after!.height)).toBe(Math.round(before!.height));
});
